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
//   parentheses, rewritten away: (a or b) and c → a and c or b and c · not (a or b) → not a and not b
//   x is defined → x · x is not defined → not x · x is none → x is None · x is divisibleby(3) → x|divisibleby:3
//   {% for a, b in d.items() %} … {% else %} → {% empty %} · items|reverse → {% for … reversed %}
//   loop.index → forloop.counter (index0, revindex, revindex0, first, last)
//   {% raw %} → {% verbatim %} · {% with a = 1 %} → {% with a=1 %} · {% autoescape false %} → off
//   {% set x = value %} → {% with x=value %} … {% endwith %} where the enclosing block (or branch) ends
//   the backend's own filters (options.filters), with {% load %} of their libraries (options.load)
//   {# multi-line #} → {% comment %} … {% endcomment %} · whitespace control ({%- -%}) is dropped
//
//   macros: definitions removed, each {{ call(…) }} replaced by the body in a {% with %} of its parameters
//   loop.length → <the loop's iterable>|length · {{ loop.cycle('a', 'b') }} → {% cycle "a" "b" %}
//
// What Django cannot express (arithmetic, ~, inline if, block {% set %}, caller(), filters without an equivalent…)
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
        if (e.name === 'length') {
          // the length of what the innermost {% for %} iterates
          const loop = [...ctx.stack].reverse().find(b => b.name === 'for')
          if (!loop) fail('loop.length outside a {% for %}')
          return `${loop.iter}|length`
        }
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
  // the backend's own Django filters (output.django.filters): kept / renamed without a warning, and they
  // take precedence over the translations below (e.g. a Django `trim` filter of your own)
  const custom = ctx.filters[e.name]
  if (custom) {
    ctx.used.add(custom)
    return one(custom)(e.args, ctx, e.name)
  }
  const fn = FILTERS[e.name]
  if (fn) return fn(e.args, ctx, e.name)
  if (NO_EQUIVALENT.has(e.name)) fail(`the ${e.name} filter`)
  // unknown: a custom filter of the backend; kept by name (Django takes at most one argument)
  ctx.warn(`the "${e.name}" filter is not a Jinja2 built-in: register it as a Django filter (and list it in output.django.filters)`)
  return one(e.name)(e.args, ctx, e.name)
}

/**
 * A Django {% if %} condition. Django has no parentheses but the same precedence as Jinja2
 * (or < and < not < comparisons), so the condition is first rewritten so that it needs none (normalize).
 */
function condition(e, ctx) {
  const n = normalize(e)
  const out = print(n, ctx)
  if (size(n) > MAX_TERMS) fail(`parentheses in conditions (more than ${MAX_TERMS} terms once rewritten)`)
  return out
}

function print(e, ctx) {
  switch (e.k) {
    case 'bin': return `${print(e.l, ctx)} ${e.op} ${print(e.r, ctx)}`
    case 'not': return `not ${print(e.e, ctx)}`
    case 'test': return test(e, ctx)
    default: return operand(e, ctx)
  }
}

const MAX_TERMS = 12
const isBool = (e, op) => e.k === 'bin' && e.op === op
const and = (l, r) => ({ k: 'bin', op: 'and', l, r })
const or = (l, r) => ({ k: 'bin', op: 'or', l, r })
const size = (e) => (isBool(e, 'and') || isBool(e, 'or') ? size(e.l) + size(e.r) : 1)

/**
 * Rewrites a condition without parentheses, keeping its meaning:
 *   (a)             → a
 *   (a or b) and c  → a and c or b and c      (distribution)
 *   not (a or b)    → not a and not b         (De Morgan)
 *   not (a and b)   → not a or not b
 *   not (a == b)    → not a == b              (not binds looser than comparisons in Django too)
 * Comparisons of conditions ((a or b) == c) cannot be rewritten: operand() fails on them.
 */
function normalize(e) {
  switch (e.k) {
    case 'group': return normalize(e.e)
    case 'bin': {
      const l = normalize(e.l)
      const r = normalize(e.r)
      if (e.op === 'or') return or(l, r)
      if (e.op === 'and') {
        if (isBool(l, 'or')) return or(normalize(and(l.l, r)), normalize(and(l.r, r)))
        if (isBool(r, 'or')) return or(normalize(and(l, r.l)), normalize(and(l, r.r)))
        // left-leaning chain: a and (b and c) prints the same, and is the same
        return and(l, r)
      }
      return e // comparison: its operands are printed (and checked) by operand()
    }
    case 'not': {
      // the negation is pushed down first (De Morgan on the written form), then distributed: smaller output
      let x = e.e
      while (x.k === 'group') x = x.e
      if (isBool(x, 'or')) return normalize(and({ k: 'not', e: x.l }, { k: 'not', e: x.r }))
      if (isBool(x, 'and')) return normalize(or({ k: 'not', e: x.l }, { k: 'not', e: x.r }))
      if (x.k === 'not') return normalize(x.e) // not not a → a (both are about a's truthiness in a condition)
      return { k: 'not', e: normalize(x) }
    }
    default: return e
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

// Open blocks: { name, withs } — `withs` counts the {% with %} opened for {% set %} in the current branch,
// closed before the branch ends ({% else %}, {% elif %}, {% empty %}, the end tag, or the end of the output).
const endWiths = (entry) => {
  const out = '{% endwith %}'.repeat(entry.withs)
  entry.withs = 0
  return out
}

function tag(body, ctx) {
  const m = /^\s*([A-Za-z_]+)\b\s*([\s\S]*?)\s*$/.exec(body)
  if (!m) fail('empty tag')
  const [, name, rest] = m
  const stack = ctx.stack
  const top = () => stack[stack.length - 1] ?? ctx.root
  const push = (n) => stack.push({ name: n, withs: 0 })
  const close = (end) => {
    const t = top()
    if (t.name !== end.slice(3)) return `{% ${end} %}`
    stack.pop()
    return `${endWiths(t)}{% ${end} %}`
  }
  switch (name) {
    case 'if': { const c = condition(parseExpr(rest), ctx); push('if'); return `{% if ${c} %}` }
    case 'elif': { const c = condition(parseExpr(rest), ctx); return `${endWiths(top())}{% elif ${c} %}` }
    case 'else': return `${endWiths(top())}${top().name === 'for' ? '{% empty %}' : '{% else %}'}`
    case 'set': {
      // {% set x = value %} → {% with x=value %}, closed where the enclosing block (or branch) ends
      const s = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/.exec(rest)
      if (!s) fail(/^[A-Za-z_][A-Za-z0-9_]*$/.test(rest) ? 'block assignments ({% set x %}…{% endset %})' : 'the {% set %} tag with several names')
      const value = operand(parseExpr(s[2]), ctx)
      const t = top()
      if (t.name === 'if') ctx.warn(`{% set ${s[1]} %} inside an {% if %}: in Django ${s[1]} is only visible until the end of that branch`)
      t.withs++
      return `{% with ${s[1]}=${value} %}`
    }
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
      const it = operand(iter, ctx)
      push('for')
      top().iter = it
      return `{% for ${targets.join(', ')} in ${it}${reversed} %}`
    }
    case 'with': {
      const pairs = splitTop(rest).map(s => s.trim()).filter(Boolean).map((pair) => {
        const w = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/.exec(pair)
        if (!w) fail('with (expected name = value)')
        return `${w[1]}=${operand(parseExpr(w[2]), ctx)}`
      })
      push('with')
      return `{% with ${pairs.join(' ')} %}`
    }
    case 'autoescape': {
      const v = /^(true|True)$/.test(rest) ? 'on' : /^(false|False)$/.test(rest) ? 'off' : fail('autoescape with an expression')
      push('autoescape')
      return `{% autoescape ${v} %}`
    }
    case 'filter': {
      const p = new Parser(lex(`tplx | ${rest}`))
      const e = p.filtered()
      if (!p.done()) fail('filter block')
      push('filter')
      return `{% filter ${operand(e, ctx).replace(/^tplx\|/, '')} %}`
    }
    case 'block': push('block'); return `{% block ${rest} %}`
    case 'extends': case 'include': {
      const p = new Parser(lex(rest))
      const target = p.primary()
      if (!p.done()) fail(`${name} with options (ignore missing, with/without context)`)
      return `{% ${name} ${argument(target, ctx)} %}`
    }
    case 'endif': case 'endfor': case 'endwith': case 'endautoescape': case 'endfilter': return close(name)
    case 'endblock': return close('endblock').replace(/\{% endblock %\}$/, `{% endblock${rest ? ` ${rest}` : ''} %}`)
  }
  fail(`the {% ${name} %} tag`)
}

// ── Public API ──────────────────────────────────────────────────

/**
 * Translates the Jinja2 tokens of a compiled output to the Django template language.
 *   options.filters: the backend's own Django filters — ['money'] or { money: 'currency' } (Jinja2 → Django name)
 *   options.load:    tag libraries to {% load %} when the output uses one of those filters
 * → { text, warnings } (warnings: what Django cannot express; those tokens are kept as written)
 */
export function jinjaToDjango(source, options = {}) {
  const { filters, load } = normalizeDjangoOptions(options)
  const warnings = []
  const warn = (m) => { if (!warnings.includes(m)) warnings.push(m) }
  const ctx = { stack: [], root: { name: null, withs: 0 }, warn, filters, used: new Set() }
  let raw = false
  const text = expandMacros(String(source ?? ''), warn).replace(TOKEN_RE, (match, v, t, c) => {
    // {% raw %} … {% endraw %}: kept verbatim
    if (raw && t != null && trim(t).trim() === 'endraw') { raw = false; return '{% endverbatim %}' }
    if (raw) return match
    try {
      if (c != null) return c.includes('\n') ? `{% comment %}${c}{% endcomment %}` : `{#${c}#}`
      if (v != null) {
        const e = parseExpr(trim(v))
        // {{ loop.cycle('odd', 'even') }} → {% cycle "odd" "even" %}
        if (e.k === 'call' && e.e.k === 'attr' && e.e.name === 'cycle' && e.e.e.k === 'var' && e.e.e.name === 'loop') {
          if (!ctx.stack.some(b => b.name === 'for')) fail('loop.cycle outside a {% for %}')
          if (!e.args.length) fail('loop.cycle() without values')
          return `{% cycle ${e.args.map(a => argument(a, ctx)).join(' ')} %}`
        }
        return `{{ ${operand(e, ctx)} }}`
      }
      const body = trim(t)
      if (/^raw$/.test(body.trim())) { raw = true; return '{% verbatim %}' }
      return tag(body, ctx)
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err
      warn(`no Django equivalent for ${err.message}: ${match.replace(/\s+/g, ' ').slice(0, 80)}`)
      return match
    }
  })
  // {% with %} opened by top-level {% set %}, and blocks left open (an end tag kept as Jinja2), closed at the end
  let end = ''
  for (const entry of [...ctx.stack].reverse()) end = `${end}${endWiths(entry)}`
  end += endWiths(ctx.root)
  const loads = ctx.used.size && load.length ? `{% load ${load.join(' ')} %}` : ''
  return { text: `${loads}${text}${end}`, warnings }
}

/**
 * Django options of a project (`output.django` in templaitor.config.yml):
 *   filters: [money, date_es] or { money: currency } — the backend's own Django filters
 *   load:    [mytags] — tag libraries that define them (or a string)
 */
export function normalizeDjangoOptions(value = {}) {
  const v = value ?? {}
  const filters = {}
  const list = v.filters ?? []
  if (Array.isArray(list)) for (const f of list) filters[String(f)] = String(f)
  else if (typeof list === 'object') for (const [k, d] of Object.entries(list)) filters[k] = String(d ?? k)
  else throw new Error('output.django.filters must be a list of filter names or a map (Jinja2 name: Django name)')
  for (const [k, d] of Object.entries(filters)) {
    if (!NAME_RE.test(k) || !NAME_RE.test(d)) throw new Error(`output.django.filters: invalid filter name "${k}: ${d}"`)
  }
  const load = (Array.isArray(v.load) ? v.load : v.load ? String(v.load).split(/[\s,]+/) : []).map(String).filter(Boolean)
  for (const l of load) if (!/^[A-Za-z_][\w.]*$/.test(l)) throw new Error(`output.django.load: invalid library name "${l}"`)
  return { filters, load }
}

// ── Macros ───────────────────────────────────────────────────────
// Django has no macros: a definition ({% macro name(a, b='x') %}…{% endmacro %}) is removed and each call
// ({{ name(1, b=2) }}) is replaced by its body, with the arguments as {% with %} variables — written in Jinja2,
// so the main pass translates them like the rest. Calls inside macros are expanded too (up to MACRO_DEPTH).

const MACRO_RE = /\{%[-+]?\s*macro\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*?)\)\s*[-+]?%\}([\s\S]*?)\{%[-+]?\s*endmacro\s*[-+]?%\}/g
const RAW_RE = /(\{%[-+]?\s*raw\s*[-+]?%\}[\s\S]*?\{%[-+]?\s*endraw\s*[-+]?%\})/
const MACRO_DEPTH = 5

/** Splits on the commas that are not inside quotes or brackets */
function splitTop(src) {
  const out = []
  let depth = 0
  let quote = null
  let cur = ''
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quote) {
      cur += ch
      if (ch === '\\') { cur += src[++i] ?? ''; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) depth--
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur)
  return out
}

/** `(…)` closes at the end of `src` (the call's argument list is the whole rest) */
function balancedCall(src) {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)$/.exec(src.trim())
  if (!m) return null
  let depth = 0
  let quote = null
  for (let i = 0; i < m[2].length; i++) {
    const ch = m[2][i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth++
    else if (ch === ')' && --depth < 0) return null
  }
  return depth === 0 ? { name: m[1], args: m[2] } : null
}

function expandMacros(source, warn) {
  if (!/\{%[-+]?\s*macro\b/.test(source)) return source
  const macros = {}
  const parts = source.split(RAW_RE) // odd indexes: {% raw %} blocks, left alone
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(MACRO_RE, (match, name, params, body) => {
      const list = splitTop(params).map(p => p.trim()).filter(Boolean)
      const sig = []
      for (const p of list) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:=\s*([\s\S]+))?$/.exec(p)
        if (!m) { warn(`no Django equivalent for macro parameters like "${p}" (macro ${name})`); return match }
        sig.push({ name: m[1], def: m[2]?.trim() })
      }
      if (/\bcaller\s*\(|\bvarargs\b|\bkwargs\b/.test(body)) { warn(`no Django equivalent for caller() / varargs / kwargs (macro ${name})`); return match }
      macros[name] = { sig, body }
      return ''
    })
  }
  if (!Object.keys(macros).length) return parts.join('')
  const expand = (text, depth) => text.replace(/\{\{([\s\S]*?)\}\}/g, (match, inner) => {
    const call = balancedCall(trim(inner))
    const macro = call && macros[call.name]
    if (!macro) return match
    if (depth >= MACRO_DEPTH) { warn(`no Django equivalent for macros nested more than ${MACRO_DEPTH} levels (${call.name})`); return match }
    const values = {}
    let pos = 0
    for (const a of splitTop(call.args).map(x => x.trim()).filter(Boolean)) {
      const kw = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)\s*([\s\S]+)$/.exec(a)
      if (kw) {
        if (!macro.sig.some(p => p.name === kw[1])) { warn(`macro ${call.name} has no parameter "${kw[1]}": ${match}`); return match }
        values[kw[1]] = kw[2]
      } else {
        if (pos >= macro.sig.length) { warn(`too many arguments for macro ${call.name}: ${match}`); return match }
        values[macro.sig[pos++].name] = a
      }
    }
    // missing arguments: their default, or empty (Jinja2's undefined prints nothing)
    const pairs = macro.sig.map(p => `${p.name} = ${values[p.name] ?? p.def ?? '""'}`)
    const body = expand(macro.body, depth + 1)
    return pairs.length ? `{% with ${pairs.join(', ')} %}${body}{% endwith %}` : body
  })
  for (let i = 0; i < parts.length; i += 2) parts[i] = expand(parts[i], 0)
  return parts.join('')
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
