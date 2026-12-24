// The `a11y-pdf` command of the browser demo (editor/demo/a11y-pdf/cli.js), over WebAssembly packages.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCli } from '../editor/demo/a11y-pdf/cli.js'
import { a11yPdfNotes } from '../src/engine/pdf.js'
import { summarizeA11yPdf } from '../src/engine/a11y-pdf.js'

const REPORT = {
  pages: 1, pdfUa: true, pdfA: null, archivalIssues: [], accessibility: [], scriptErrors: [], missingGlyphs: '',
  unloadedImages: [], unloadedStylesheets: [], fields: 0, unfillable: [], unloadedAttachments: [], unloadedFonts: [], missing: [], rounds: 1,
}

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-demo-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const at = (f) => path.join(dir, f)
  fs.mkdirSync(at('static'))
  fs.writeFileSync(at('in.html'), '<p>hello</p>')
  fs.writeFileSync(at('static/logo.svg'), '<svg/>')
  fs.writeFileSync(at('secret.txt'), 'no')
  return at
}

test('demo a11y-pdf: version, help, arguments and exit codes of `render`', async (t) => {
  const at = workspace(t)
  let report = REPORT
  let seen
  const cli = createCli({ version: '9.9.9', render: async (html, options) => { seen = { html, options }; return { pdf: new Uint8Array([1, 2]), report } } })
  assert.equal(cli.sync(['--version']).stdout, 'a11y-pdf 9.9.9\n')
  // what the engine looks for to know the features of the binary
  for (const flag of ['--root', '--pdf-a', '--fillable-forms', '--attach']) assert.ok(cli.sync(['render', '--help']).stdout.includes(flag), flag)
  assert.ok(cli.sync(['check', '--help']).stdout.includes('--standard'))
  assert.equal(cli.sync(['render', at('in.html')]), null)

  const args = ['render', at('in.html'), '--output', at('out.pdf'), '--format', 'json', '--base', at('static')]
  let r = await cli.run(args)
  assert.equal(r.code, 0)
  assert.equal(seen.html, '<p>hello</p>')
  assert.deepEqual([...fs.readFileSync(at('out.pdf'))], [1, 2])

  // files of the base directory only, and never the network
  const load = seen.options.fetch
  assert.equal(new TextDecoder().decode(await load(new URL('logo.svg', seen.options.baseUrl).href)), '<svg/>')
  for (const url of [new URL('../secret.txt', seen.options.baseUrl).href, new URL('none.svg', seen.options.baseUrl).href, 'https://example.com/a.png', 'nonsense']) {
    assert.equal(await load(url), null, url)
  }

  // accessibility errors: exit code 1, and a file only when allowed
  fs.rmSync(at('out.pdf'))
  report = { ...REPORT, pdfUa: false, accessibility: [{ rule: 'ua1-7.3-1', severity: 'error', message: 'No alt' }], unloadedImages: ['x.png'] }
  r = await cli.run(args)
  assert.equal(r.code, 1)
  assert.equal(fs.existsSync(at('out.pdf')), false)
  r = await cli.run([...args, '--allow-inaccessible'])
  assert.equal(r.code, 1)
  assert.equal(fs.existsSync(at('out.pdf')), true)
  assert.deepEqual(a11yPdfNotes(JSON.parse(r.stdout)), ['a11y-pdf error (ua1-7.3-1): No alt', 'a11y-pdf: image not loaded: x.png'])

  // PDF/A that cannot be: nothing is written
  fs.rmSync(at('out.pdf'))
  report = { ...REPORT, archivalIssues: ['why'] }
  r = await cli.run([...args, '--allow-inaccessible', '--pdf-a', '3b', '--fillable-forms'])
  assert.deepEqual([r.code, seen.options.pdfA, seen.options.fillableForms, fs.existsSync(at('out.pdf'))], [1, '3b', true, false])
  assert.deepEqual(JSON.parse(r.stdout).archival_issues, ['why'])

  // not supported, or no such file: exit code 2 with a message
  for (const bad of [['render', '--scripts', at('in.html')], ['render', at('none.html'), '--output', at('o')], ['rules'], ['toString']]) {
    r = await cli.run(bad)
    assert.equal(r.code, 2, bad.join(' '))
    assert.match(r.stderr, /^a11y-pdf: /)
  }
})

const vendor = path.resolve(import.meta.dirname, '../vendor/a11y-pdf')
test('demo a11y-pdf: the WebAssembly packages render and check a PDF/UA-1 document', { skip: !fs.existsSync(vendor) && 'vendor/a11y-pdf is missing (scripts/a11y-pdf-wasm.sh)' }, async (t) => {
  const at = workspace(t)
  const load = (f) => import(new URL(`../vendor/a11y-pdf/${f}`, import.meta.url))
  const [{ createRenderer }, { check }, { version }] = await Promise.all([load('render-wasm/index.js'), load('checker/index.js'), load('version.js')])
  const cli = createCli({ version, check, render: (await createRenderer()).render })
  fs.writeFileSync(at('in.html'), '<!doctype html><html lang="en"><title>T</title><h1>Hello</h1><p>Text</p></html>')
  const r = await cli.run(['render', at('in.html'), '--output', at('out.pdf'), '--format', 'json'])
  assert.equal(r.code, 0, r.stderr || r.stdout)
  assert.equal(fs.readFileSync(at('out.pdf')).subarray(0, 5).toString(), '%PDF-')
  const c = await cli.run(['check', '--format', 'json', at('out.pdf')])
  assert.equal(c.code, 0, c.stderr || c.stdout)
  const summary = summarizeA11yPdf(JSON.parse(c.stdout))
  assert.ok(summary.compliant && summary.passedRules > 20)
  assert.equal((await cli.run(['check', at('in.html')])).code, 2)
})
