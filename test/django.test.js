import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { jinjaToDjango, normalizeSyntax } from '../src/shared/django.js'
import { loadProject } from '../src/engine/project.js'
import { compileProject, previewDraft } from '../src/engine/pipeline.js'
import { createEngine } from '../src/index.js'

const DEMO = path.resolve(import.meta.dirname, '../examples/demo')
const dj = (s) => jinjaToDjango(s).text

test('django: variables, filters, conditions and loops are translated', () => {
  assert.equal(dj("{{ user['name'] }} {{ items[0].x }} {{ d.items() }}"), '{{ user.name }} {{ items.0.x }} {{ d.items }}')
  assert.equal(dj("{{ x | default('—') | upper }}"), '{{ x|default:"—"|upper }}')
  assert.equal(dj("{{ t | round(2) }} {{ l | join(', ') }} {{ s | truncate(10) }} {{ s | capitalize }}"),
    '{{ t|floatformat:2 }} {{ l|join:", " }} {{ s|truncatechars:10 }} {{ s|capfirst }}')
  assert.equal(dj("{% if a and not b %}1{% elif c == 'x' and d is not none %}2{% else %}3{% endif %}"),
    '{% if a and not b %}1{% elif c == "x" and d is not None %}2{% else %}3{% endif %}')
  assert.equal(dj('{% if x is defined and y is not defined and n is divisibleby 3 %}{% endif %}'),
    '{% if x and not y and n|divisibleby:3 %}{% endif %}')
  assert.equal(dj('{% for k, v in d.items() %}{{ loop.index }}{% if loop.last %}.{% endif %}{% else %}-{% endfor %}'),
    '{% for k, v in d.items %}{{ forloop.counter }}{% if forloop.last %}.{% endif %}{% empty %}-{% endfor %}')
  // an {% else %} of an {% if %} inside a {% for %} stays an else
  assert.equal(dj('{% for i in l %}{% if i %}a{% else %}b{% endif %}{% else %}c{% endfor %}'),
    '{% for i in l %}{% if i %}a{% else %}b{% endif %}{% empty %}c{% endfor %}')
  assert.equal(dj('{% for x in items | reverse %}{% endfor %}'), '{% for x in items reversed %}{% endfor %}')
  assert.equal(dj('{%- if x -%} y {%- endif %}'), '{% if x %} y {% endif %}')
  assert.equal(dj('{% raw %}{{ keep }}{% endraw %}'), '{% verbatim %}{{ keep }}{% endverbatim %}')
  assert.equal(dj('{# one #}{# two\nlines #}'), '{# one #}{% comment %} two\nlines {% endcomment %}')
  assert.equal(dj('{% with a = 1, b = c.d %}{% endwith %}{% autoescape false %}{% endautoescape %}'),
    '{% with a=1 b=c.d %}{% endwith %}{% autoescape off %}{% endautoescape %}')
  // HTML around the tokens is untouched
  assert.equal(dj('<a href="{{ url }}?a=1&amp;b=2">{{ label }}</a>'), '<a href="{{ url }}?a=1&amp;b=2">{{ label }}</a>')
})

test('django: what Django cannot express is kept and reported', () => {
  for (const src of ['{{ a ~ b }}', '{{ a + 1 }}', "{{ 'a' if b else 'c' }}", '{% set x = 1 %}', '{{ x | trim }}',
    '{% if (a or b) and c %}{% endif %}', '{{ loop.length }}', '{{ f(x) }}', '{{ d[key] }}']) {
    const r = jinjaToDjango(src)
    assert.equal(r.text, src)
    assert.equal(r.warnings.length, 1, src)
    assert.match(r.warnings[0], /no Django equivalent/)
  }
  // a filter that is not a Jinja2 built-in (the backend's own) is kept by name, with a warning
  const custom = jinjaToDjango("{{ total | money('EUR') }}")
  assert.equal(custom.text, '{{ total|money:"EUR" }}')
  assert.match(custom.warnings[0], /registered as a Django filter/)
  assert.equal(normalizeSyntax(undefined), 'jinja2')
  assert.equal(normalizeSyntax('Django'), 'django')
  assert.throws(() => normalizeSyntax('twig'), /Unknown output syntax/)
})

test('django: compile, raw preview and the library export the chosen syntax', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-django-'))
  const project = loadProject(DEMO, { outDir })
  assert.equal(project.output.syntax, 'jinja2')
  assert.throws(() => loadProject(DEMO, { output: { syntax: 'twig' } }), /Unknown output syntax/)
  const { files, issues } = await compileProject(project, { target: 'orders/order-confirmation', log: null, syntax: 'django' })
  assert.ok(!issues.some(i => /^Django:/.test(i.message)), issues.map(i => i.message).join('\n'))
  const html = fs.readFileSync(files.find(f => f.endsWith('.en-US.html')), 'utf8')
  assert.match(html, /\{% for item in items %\}/)
  assert.match(html, /\{\{ first_name \}\}/)
  // output.syntax in the config is the default
  const djProject = loadProject(DEMO, { outDir, output: { syntax: 'django' } })
  assert.equal(djProject.output.syntax, 'django')

  const mjml = '<mjml><mj-body><mj-section><mj-column><mj-text>{{ name | default("you") }} {{ a ~ b }}</mj-text></mj-column></mj-section></mj-body></mjml>'
  const raw = await previewDraft(project, { mjml, mode: 'raw', syntax: 'django' })
  assert.equal(raw.syntax, 'django')
  assert.match(raw.html, /\{\{ name\|default:"you" \}\}/)
  assert.ok(raw.warnings.some(w => /^Django: no Django equivalent for concatenation/.test(w)))
  assert.equal((await previewDraft(project, { mjml, mode: 'raw' })).syntax, 'jinja2')

  const engine = createEngine({ cwd: DEMO, overrides: { outDir } })
  const out = await engine.compile('orders/order-confirmation', { lang: 'en', syntax: 'django' })
  assert.equal(out.syntax, 'django')
  assert.match(out.html, /\{% if tracking_url %\}/)
  assert.equal((await engine.compile('orders/order-confirmation', { lang: 'en' })).syntax, 'jinja2')
})

// With Python + Django installed, the compiled output is loaded and rendered by Django itself
const python = ['python3', 'python'].find(bin => spawnSync(bin, ['-c', 'import django'], { stdio: 'ignore' }).status === 0)
test('django: Django renders the compiled demo templates like Jinja2 does', { skip: !python && 'Django is not installed' }, async () => {
  const engine = createEngine({ cwd: DEMO })
  const data = (await import('json5')).default.parse(fs.readFileSync(path.join(DEMO, 'templates/orders/order-confirmation/order-confirmation.json5'), 'utf8'))
  const out = await engine.compile('orders/order-confirmation', { lang: 'en', syntax: 'django' })
  const expected = await engine.render('orders/order-confirmation', { lang: 'en', data, validate: false })
  const script = `
import sys, json, django
from django.conf import settings
settings.configure(TEMPLATES=[{'BACKEND': 'django.template.backends.django.DjangoTemplates'}])
django.setup()
from django.template import Template, Context
x = json.load(sys.stdin)
print(json.dumps({k: Template(x[k]).render(Context(x['data'])) for k in ('html', 'text', 'subject')}))
`
  const r = spawnSync(python, ['-I', '-c', script], { input: JSON.stringify({ ...out, data }), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const rendered = JSON.parse(r.stdout)
  const norm = (s) => s.replace(/\s+/g, ' ').trim()
  assert.equal(norm(rendered.subject), norm(expected.subject))
  assert.equal(norm(rendered.text), norm(expected.text))
  assert.equal(norm(rendered.html), norm(expected.html))
})
