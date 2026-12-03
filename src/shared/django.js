// Jinja2 → Django template language.
//
// Templates are written (and previewed) in Jinja2; the compiled output can be exported in Django syntax
// instead (`output.syntax: django`). This module translates the tokens of a compiled output
// ({{ }}, {% %}, {# #}); everything else is left byte for byte.
//
// What translates:
//   {{ a.b }} · {{ a['b'] }} → {{ a.b }} · {{ items[0] }} → {{ items.0 }} · {{ d.items() }} → {{ d.items }}
//   filters: {{ x | default('—') }} → {{ x|default:"—" }}, upper/lower/title/capitalize/length/join/
//            truncate/round/escape/safe/striptags/urlencode/wordcount/first/last/… (see FILTERS)
//   {% if a and not b %} · {% elif %} · {% else %} · comparisons, in / not in, true/false/none
//   x is defined → x · x is not defined → not x · x is none → x is None · x is divisibleby(3) → x|divisibleby:3
//   {% for a, b in d.items() %} … {% else %} → {% empty %} · items|reverse → {% for … reversed %}
//   loop.index → forloop.counter (index0, revindex, revindex0, first, last)
//   {% raw %} → {% verbatim %} · {% with a = 1 %} → {% with a=1 %} · {% autoescape false %} → off
//   {# multi-line #} → {% comment %} … {% endcomment %} · whitespace control ({%- -%}) is dropped
//
// What Django cannot express (arithmetic, ~, inline if, {% set %}, macros, filters without an equivalent…)
// is kept as written and reported as a warning: Django would refuse to load it.
//
// Browser-safe (no Node imports).

const TOKEN_RE = /\{\{([\s\S]*?)\}\}|\{%([\s\S]*?)%\}|\{#([\s\S]*?)#\}/g

class Unsupported extends Error {}
const fail = (msg) => { throw new Unsupported(msg) }

// ── Expression tokenizer ────────────────────────────────────────

const LEX_RE = /\s+|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\d+(?:\.\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(==|!=|<=|>=|\/\/|\*\*|[<>|.()[\],+\-*/%~=:{}])/y

function lex(src) {
  const out = []
  LEX_RE.lastIndex = 0
  let i = 0
  while (i < src.length) {
    LEX_RE.lastIndex = i
    const m = LEX_RE.exec(src)
    if (!m) fail(`unexpected "${src.slice(i, i + 10)}"`)
    i = LEX_RE.lastIndex
    if (m[1] != null) out.push({ t: 'str', v: unquote(m[1]) })
    else if (m[2] != null) out.push({ t: 'num', v: m[2] })
    else if (m[3] != null) out.push({ t: 'name', v: m[3] })
    else if (m[4] != null) out.push({ t: 'op', v: m[4] })
  }
  return out
}

const unquote = (s) => s.slice(1, -1).replace(/\\(.)/g, '$1')

// ── Parser (Jinja2 expression grammar → small AST) ──────────────

class Parser {
  constructor(tokens) { this.tk = tokens; this.i = 0 }
  peek(o = 0) { return this.tk[this.i + o] }
  is(v, o = 0) { const t = this.peek(o); return !!t && (t.t === 'op' || t.t === 'name') && t.v === v }
  next() { return this.tk[this.i++] }
  eat(v) { if (!this.is(v)) fail(`expected "${v}"`); return this.next() }
  done() { return this.i >= this.tk.length }
  name() { const t = this.next(); if (t?.t !== 'name') fail('expected a name'); return t.v }

  expr() {
    const e = this.or()
    if (this.is('if')) fail('inline if (a if c else b)')
    return e
  }
  or() { let l = this.and(); while (this.is('or')) { this.next(); l = { k: 'bin', op: 'or', l, r: this.and() } } return l }
  and() { let l = this.not(); while (this.is('and')) { this.next(); l = { k: 'bin', op: 'and', l, r: this.not() } } return l }
  not() { if (this.is('not')) { this.next(); return { k: 'not', e: this.not() } } return this.compare() }
  compare() {
    let l = this.arith()
    for (;;) {
      const t = this.peek()
      if (t?.t === 'op' && ['==', '!=', '<', '>', '<=', '>='].includes(t.v)) { this.next(); l = { k: 'bin', op: t.v, l, r: this.arith() }; continue }
      if (this.is('in')) { this.next(); l = { k: 'bin', op: 'in', l, r: this.arith() }; continue }
      if (this.is('not') && this.is('in', 1)) { this.next(); this.next(); l = { k: 'bin', op: 'not in', l, r: this.arith() }; continue }
      if (this.is('is')) {
        this.next()
        const negated = this.is('not') ? (this.next(), true) : false
        const test = this.name()
        const args = this.is('(') ? this.args() : (this.peek()?.t === 'num' || this.peek()?.t === 'str') ? [this.primary()] : []
        l = { k: 'test', e: l, test, args, negated }
        continue
      }
      return l
    }
  }
  arith() {
    const l = this.unary()
    const t = this.peek()
    if (t?.t === 'op' && ['+', '-', '*', '/', '//', '%', '**', '~'].includes(t.v)) fail(t.v === '~' ? 'concatenation (~)' : `arithmetic (${t.v})`)
    return l
  }
  unary() {
    if (this.is('-') && this.peek(1)?.t === 'num') { this.next(); return { k: 'num', v: `-${this.next().v}` } }
    if (this.is('-') || this.is('+')) fail(`unary ${this.peek().v}`)
    return this.filtered()
  }
  filtered() {
    let e = this.postfix()
    while (this.is('|')) {
      this.next()
      let name = this.name()
      while (this.is('.')) { this.next(); name += `.${this.name()}` }
      const args = this.is('(') ? this.args() : []
      e = { k: 'filter', e, name, args }
    }
    return e
  }
  postfix() {
    let e = this.primary()
    for (;;) {
      if (this.is('.')) { this.next(); const t = this.next(); if (t?.t !== 'name' && t?.t !== 'num') fail('expected an attribute'); e = { k: 'attr', e, name: t.v }; continue }
      if (this.is('[')) {
        this.next()
        const key = this.expr()
        if (this.is(':')) fail('slices ([a:b])')
        this.eat(']')
        e = { k: 'item', e, key }
        continue
      }
      if (this.is('(')) { e = { k: 'call', e, args: this.args() }; continue }
      return e
    }
  }
  args() {
    this.eat('(')
    const args = []
    while (!this.is(')')) {
      if (this.peek()?.t === 'name' && this.is('=', 1)) fail('keyword arguments')
      args.push(this.expr())
      if (!this.is(')')) this.eat(',')
      if (this.done()) fail('unclosed (')
    }
    this.eat(')')
    return args
  }
  primary() {
    const t = this.next()
    if (!t) fail('unexpected end of expression')
    if (t.t === 'str') {
      // adjacent string literals are concatenated in Jinja2
      let v = t.v
      while (this.peek()?.t === 'str') v += this.next().v
      return { k: 'str', v }
    }
    if (t.t === 'num') return { k: 'num', v: t.v }
    if (t.t === 'name') {
      if (/^(true|True)$/.test(t.v)) return { k: 'const', v: 'True' }
      if (/^(false|False)$/.test(t.v)) return { k: 'const', v: 'False' }
      if (/^(none|None)$/.test(t.v)) return { k: 'const', v: 'None' }
      return { k: 'var', name: t.v }
    }
    if (t.v === '(') { const e = this.expr(); this.eat(')'); return { k: 'group', e } }
    if (t.v === '[' || t.v === '{') fail('list and dict literals')
    fail(`unexpected "${t.v}"`)
  }
}

function parseExpr(src) {
  const p = new Parser(lex(src))
  const e = p.expr()
  if (!p.done()) fail(`unexpected "${p.peek().v}"`)
  return e
}

// ── Printer (AST → Django) ──────────────────────────────────────

const LOOP = { index: 'counter', index0: 'counter0', revindex: 'revcounter', revindex0: 'revcounter0', first: 'first', last: 'last' }
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

const str = (v) => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/** A Django "filter expression" operand: variable path or literal, with filters (no spaces) */
function operand(e, ctx) {
  switch (e.k) {
    case 'str': return str(e.v)
    case 'num': return e.v
    case 'const': return e.v
    case 'var':
      if (e.name === 'loop') fail('loop on its own (use loop.index, loop.first…)')
      if (e.name.startsWith('_')) fail(`names starting with "_" (${e.name})`)
      return e.name
    case 'attr': {
      if (e.e.k === 'var' && e.e.name === 'loop') {
        if (!LOOP[e.name]) fail(`loop.${e.name}`)
        return `forloop.${LOOP[e.name]}`
      }
      if (String(e.name).startsWith('_')) fail(`attributes starting with "_" (${e.name})`)
      return `${operand(e.e, ctx)}.${e.name}`
    }
    case 'item': {
      if (e.key.k === 'str' && NAME_RE.test(e.key.v) && !e.key.v.startsWith('_')) return `${operand(e.e, ctx)}.${e.key.v}`
      if (e.key.k === 'num' && /^\d+$/.test(e.key.v)) return `${operand(e.e, ctx)}.${e.key.v}`
      fail('subscripts with a variable or non-name key ([key])')
      break
    }
    case 'call':
      if (e.args.length) fail('calls with arguments')
      if (e.e.k !== 'attr') fail('function calls')
      return operand(e.e, ctx) // methods without arguments: Django calls callables itself
    case 'filter': return `${operand(e.e, ctx)}${filter(e, ctx)}`
    case 'group': return operand(e.e, ctx)
    case 'test': case 'bin': case 'not':
      fail('a condition where a value is expected')
  }
  fail('expression')
}

/** Filter argument: a literal or a variable path (Django takes one) */
function argument(e, ctx) {
  if (['str', 'num', 'const', 'var', 'attr', 'item'].includes(e.k)) return operand(e, ctx)
  fail('filter arguments that are not a value or a variable')
}

// Jinja2 filter → Django filter. A function returns `|name[:arg]` or fails.
const one = (dj) => (args, ctx, name) => {
  if (args.length > 1) fail(`${name}() with more than one argument`)
  return args.length ? `|${dj}:${argument(args[0], ctx)}` : `|${dj}`
}
const none = (dj) => (args, ctx, name) => {
  if (args.length) fail(`${name}() with arguments`)
  return `|${dj}`
}
const FILTERS = {
  default: (args, ctx) => `|default:${args.length ? argument(args[0], ctx) : '""'}`, // (Jinja2's 2nd argument: Django always treats falsy values as missing)
  upper: none('upper'), lower: none('lower'), title: none('title'), capitalize: none('capfirst'),
  length: none('length'), count: none('length'), first: none('first'), last: none('last'),
  safe: none('safe'), escape: none('escape'), forceescape: none('force_escape'), striptags: none('striptags'),
  urlencode: none('urlencode'), urlize: none('urlize'), wordcount: none('wordcount'),
  filesizeformat: none('filesizeformat'), random: none('random'), list: none('make_list'),
  string: none('stringformat:"s"'),
  join: (args, ctx) => {
    if (args.length > 1) fail('join() with an attribute')
    return `|join:${args.length ? argument(args[0], ctx) : '""'}`
  },
  center: one('center'), wordwrap: (args, ctx) => {
    if (args.length > 1) fail('wordwrap() with more than one argument')
    return `|wordwrap:${args.length ? argument(args[0], ctx) : '79'}`
  },
  truncate: (args, ctx) => {
    if (args.length > 1) fail('truncate() with more than one argument')
    return `|truncatechars:${args.length ? argument(args[0], ctx) : '255'}`
  },
  round: (args, ctx) => {
    if (args.length > 1) fail('round() with a method')
    return `|floatformat:${args.length ? argument(args[0], ctx) : '0'}`
  },
}
FILTERS.d = FILTERS.default
FILTERS.e = FILTERS.escape
// Jinja2 filters with no Django equivalent (a custom filter would be needed)
const NO_EQUIVALENT = new Set(['abs', 'attr', 'batch', 'dictsort', 'float', 'format', 'groupby', 'indent', 'int', 'items',
  'map', 'max', 'min', 'pprint', 'reject', 'rejectattr', 'replace', 'reverse', 'select', 'selectattr', 'slice', 'sort',
  'sum', 'tojson', 'trim', 'unique', 'xmlattr'])

function filter(e, ctx) {
  const fn = FILTERS[e.name]
  if (fn) return fn(e.args, ctx, e.name)
  if (NO_EQUIVALENT.has(e.name)) fail(`the ${e.name} filter`)
  // unknown: a custom filter of the backend; kept by name (Django takes at most one argument)
  ctx.warn(`the "${e.name}" filter is not a Jinja2 built-in: it must be registered as a Django filter too`)
  return one(e.name)(e.args, ctx, e.name)
}

/** A Django {% if %} condition (no parentheses: precedence is the same as Jinja2's) */
function condition(e, ctx) {
  switch (e.k) {
    case 'bin': return `${condition(e.l, ctx)} ${e.op} ${condition(e.r, ctx)}`
    case 'not': return `not ${condition(e.e, ctx)}`
    case 'group':
      if (['bin', 'not', 'test'].includes(e.e.k)) fail('parentheses in conditions')
      return condition(e.e, ctx)
    case 'test': return test(e, ctx)
    default: return operand(e, ctx)
  }
}

function test(e, ctx) {
  const v = operand(e.e, ctx)
  const not = e.negated ? 'not ' : ''
  switch (e.test) {
    case 'defined': return `${not}${v}`
    case 'undefined': return e.negated ? v : `not ${v}`
    case 'none': return `${v} is ${e.negated ? 'not ' : ''}None`
    case 'true': return `${v} is ${e.negated ? 'not ' : ''}True`
    case 'false': return `${v} is ${e.negated ? 'not ' : ''}False`
    case 'even': return `${not}${v}|divisibleby:2`
    case 'odd': return `${e.negated ? '' : 'not '}${v}|divisibleby:2`
    case 'divisibleby':
      if (e.args.length !== 1) fail('divisibleby without one argument')
      return `${not}${v}|divisibleby:${argument(e.args[0], ctx)}`
    case 'sameas':
      if (e.args.length !== 1) fail('sameas without one argument')
      return `${v} is ${e.negated ? 'not ' : ''}${argument(e.args[0], ctx)}`
    case 'eq': case 'equalto': case 'ne': case 'lt': case 'le': case 'gt': case 'ge': {
      if (e.args.length !== 1) fail(`${e.test} without one argument`)
      const op = { eq: '==', equalto: '==', ne: '!=', lt: '<', le: '<=', gt: '>', ge: '>=' }[e.test]
      return `${not}${v} ${op} ${argument(e.args[0], ctx)}`
    }
  }
  fail(`the "${e.test}" test`)
}

// ── Tags ─────────────────────────────────────────────────────────

const BLOCKS = { if: 'endif', for: 'endfor', with: 'endwith', autoescape: 'endautoescape', filter: 'endfilter', block: 'endblock' }

function tag(body, ctx) {
  const m = /^\s*([A-Za-z_]+)\b\s*([\s\S]*?)\s*$/.exec(body)
  if (!m) fail('empty tag')
  const [, name, rest] = m
  const stack = ctx.stack
  const top = () => stack[stack.length - 1]
  const close = (end) => {
    if (top() === end.slice(3)) stack.pop()
    return `{% ${end} %}`
  }
  switch (name) {
    case 'if': stack.push('if'); return `{% if ${condition(parseExpr(rest), ctx)} %}`
    case 'elif': return `{% elif ${condition(parseExpr(rest), ctx)} %}`
    case 'else': return top() === 'for' ? '{% empty %}' : '{% else %}'
    case 'for': {
      const f = /^([\s\S]+?)\s+in\s+([\s\S]+)$/.exec(rest)
      if (!f) fail('for without "in"')
      const targets = f[1].split(',').map(s => s.trim())
      if (!targets.every(t => NAME_RE.test(t))) fail('for targets that are not plain names')
      const p = new Parser(lex(f[2]))
      let iter = p.filtered()
      if (p.is('if')) fail('for … if (filtered loops)')
      if (p.is('recursive')) fail('recursive loops')
      if (!p.done()) fail(`unexpected "${p.peek().v}"`)
      let reversed = ''
      if (iter.k === 'filter' && iter.name === 'reverse' && !iter.args.length) { iter = iter.e; reversed = ' reversed' }
      stack.push('for')
      return `{% for ${targets.join(', ')} in ${operand(iter, ctx)}${reversed} %}`
    }
    case 'with': {
      const pairs = rest.split(',').map(s => s.trim()).filter(Boolean).map((pair) => {
        const w = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/.exec(pair)
        if (!w) fail('with (expected name = value)')
        return `${w[1]}=${operand(parseExpr(w[2]), ctx)}`
      })
      stack.push('with')
      return `{% with ${pairs.join(' ')} %}`
    }
    case 'autoescape': {
      const v = /^(true|True)$/.test(rest) ? 'on' : /^(false|False)$/.test(rest) ? 'off' : fail('autoescape with an expression')
      stack.push('autoescape')
      return `{% autoescape ${v} %}`
    }
    case 'filter': {
      const p = new Parser(lex(`tplx | ${rest}`))
      const e = p.filtered()
      if (!p.done()) fail('filter block')
      stack.push('filter')
      return `{% filter ${operand(e, ctx).replace(/^tplx\|/, '')} %}`
    }
    case 'block': stack.push('block'); return `{% block ${rest} %}`
    case 'extends': case 'include': {
      const p = new Parser(lex(rest))
      const target = p.primary()
      if (!p.done()) fail(`${name} with options (ignore missing, with/without context)`)
      return `{% ${name} ${argument(target, ctx)} %}`
    }
    case 'endif': case 'endfor': case 'endwith': case 'endautoescape': case 'endfilter': return close(name)
    case 'endblock': close('endblock'); return `{% endblock${rest ? ` ${rest}` : ''} %}`
  }
  fail(`the {% ${name} %} tag`)
}

// ── Public API ──────────────────────────────────────────────────

/**
 * Translates the Jinja2 tokens of a compiled output to the Django template language.
 * → { text, warnings } (warnings: what Django cannot express; those tokens are kept as written)
 */
export function jinjaToDjango(source) {
  const warnings = []
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m) }
  const ctx = { stack: [], warn }
  let raw = false
  const text = String(source ?? '').replace(TOKEN_RE, (match, v, t, c) => {
    // {% raw %} … {% endraw %}: kept verbatim
    if (raw && t != null && trim(t).trim() === 'endraw') { raw = false; return '{% endverbatim %}' }
    if (raw) return match
    try {
      if (c != null) return c.includes('\n') ? `{% comment %}${c}{% endcomment %}` : `{#${c}#}`
      if (v != null) return `{{ ${operand(parseExpr(trim(v)), ctx)} }}`
      const body = trim(t)
      if (/^raw$/.test(body.trim())) { raw = true; return '{% verbatim %}' }
      return tag(body, ctx)
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err
      warn(`no Django equivalent for ${err.message}: ${match.replace(/\s+/g, ' ').slice(0, 80)}`)
      return match
    }
  })
  return { text, warnings }
}

/** Removes Jinja2 whitespace control (`{%-`, `-%}`, `+`): Django has none */
const trim = (inner) => inner.replace(/^[-+]/, '').replace(/[-+]$/, '')

/** Output syntaxes a project can export */
export const SYNTAXES = ['jinja2', 'django']

export function normalizeSyntax(value) {
  const v = String(value ?? 'jinja2').toLowerCase().replace(/^jinja$/, 'jinja2')
  if (!SYNTAXES.includes(v)) throw new Error(`Unknown output syntax "${value}" (expected ${SYNTAXES.join(' or ')})`)
  return v
}
