// PDF options that not every engine has: PDF/A, fillable forms and attached files
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  pdfOptions, pdfOptionProblems, requiredFeatures, injectPrintCss, engineOptions, a11yPdfNotes,
  resolveEngine, resetEngineCache, engineAvailable, renderPdf,
} from '../src/engine/pdf.js'
import { validatePdf, listValidators } from '../src/engine/validate.js'

const PAGE = '<!DOCTYPE html><html lang="en"><head><title>Report</title></head><body><h1>Report</h1>' +
  '<form><label>Name <input type="text" name="name" value="Ada"></label></form></body></html>'
const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-static-'))
fs.writeFileSync(path.join(staticDir, 'sales data.csv'), 'month,total\nMay,10\n')
test.after(() => fs.rmSync(staticDir, { recursive: true, force: true }))

test('PDF/A, forms and attachments: frontmatter options', () => {
  const plain = pdfOptions({})
  assert.deepEqual([plain.pdfa, plain.fillable, plain.attachments], [null, false, []])
  assert.deepEqual(requiredFeatures(plain), [])
  assert.deepEqual(['3b', '3B', 'PDF/A-3b', 'pdfa-3b'].map(pdfa => pdfOptions({ pdf: { pdfa } }).pdfa), ['3b', '3b', '3b', '3b'])
  const o = pdfOptions({ pdf: { pdfa: '3a', fillable: true, attachments: ['/static/a.csv', { file: 'b/c.xml', description: 'Data' }] } })
  assert.deepEqual(o.attachments, [{ file: 'a.csv', description: '' }, { file: 'b/c.xml', description: 'Data' }])
  assert.deepEqual(requiredFeatures(o), ['pdfa', 'fillable', 'attachments'])
})

test('PDF/A, forms and attachments: problems are reported', () => {
  const problems = (pdf) => pdfOptionProblems(pdfOptions({ pdf }), { staticDir })
  assert.deepEqual(problems({ pdfa: '3b', attachments: ['sales data.csv'] }), [])
  assert.match(problems({ pdfa: '1b' })[0], /Unknown PDF\/A level "1b"/)
  assert.match(problems({ pdfa: '2b', attachments: ['sales data.csv'] })[0], /PDF\/A-2b does not allow attachments/)
  assert.match(problems({ attachments: ['missing.csv'] })[0], /not found in the static directory .*missing\.csv/)
  for (const file of ['../secret', 'a/../../secret', '', '/static/../secret']) {
    assert.match(problems({ attachments: [{ file }] })[0], /Not a file of the static directory/, file)
  }
})

test('attachments: <link rel="attachment"> in the print HTML, escaped, never outside the static directory', () => {
  const o = pdfOptions({ pdf: { attachments: [{ file: 'sales data.csv', description: 'The "$& <figures>"' }, '../secret'] } })
  const html = injectPrintCss(PAGE, o)
  assert.ok(html.includes('<link rel="attachment" href="/static/sales%20data.csv" title="The &quot;$&amp; &lt;figures&gt;&quot;">'), html)
  assert.equal(html.match(/rel="attachment"/g).length, 1)
  assert.doesNotMatch(injectPrintCss(PAGE, pdfOptions({})), /rel="attachment"/)
})

test('backend options: only the engines that write what the document asks for', () => {
  assert.deepEqual(Object.keys(engineOptions(pdfOptions({}))), ['weasyprint', 'prince', 'a11y-pdf', 'chromium'])
  assert.deepEqual(Object.keys(engineOptions(pdfOptions({ pdf: { attachments: ['a.csv'] } }))), ['weasyprint', 'a11y-pdf'])
  assert.deepEqual(engineOptions(pdfOptions({ pdf: { pdfa: '3b', fillable: true } })), {
    'a11y-pdf': { args: ['render', '--allow-inaccessible', '--format', 'json', '--pdf-a', '3b', '--fillable-forms'] },
  })
  assert.deepEqual(a11yPdfNotes({ unloaded_attachments: ['x.csv'], unfillable: ['a file field'] }),
    ['a11y-pdf: attachment not loaded: x.csv', 'a11y-pdf: not fillable: a file field'])
})

test('engine choice: an engine without the feature is an error, never a silent loss', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-engines-'))
  const saved = Object.fromEntries(['TEMPLAITOR_WEASYPRINT', 'TEMPLAITOR_PRINCE', 'TEMPLAITOR_A11Y_PDF', 'TEMPLAITOR_PDF_ENGINE'].map(k => [k, process.env[k]]))
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v == null) delete process.env[k]; else process.env[k] = v
    resetEngineCache()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  if (process.platform === 'win32') return t.skip('the stand-in engines are shell scripts')
  const stub = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`); fs.chmodSync(f, 0o755); return f }
  process.env.TEMPLAITOR_WEASYPRINT = stub('weasyprint', 'exit 0')
  process.env.TEMPLAITOR_PRINCE = path.join(dir, 'missing')
  process.env.TEMPLAITOR_A11Y_PDF = stub('a11y-pdf', 'echo "--root --pdf-a --fillable-forms --attach"')
  delete process.env.TEMPLAITOR_PDF_ENGINE
  resetEngineCache()
  assert.equal(resolveEngine(null), 'weasyprint')
  assert.equal(resolveEngine(null, ['attachments']), 'weasyprint')
  assert.equal(resolveEngine(null, ['pdfa']), 'a11y-pdf')
  assert.equal(resolveEngine('auto', ['fillable', 'attachments']), 'a11y-pdf')
  assert.throws(() => resolveEngine('weasyprint', ['pdfa']), (e) => e.status === 400 && /WeasyPrint engine does not write PDF\/A .*use a11y-pdf/.test(e.message))
  assert.throws(() => resolveEngine('chromium', ['attachments']), /use weasyprint or a11y-pdf/)
  await assert.rejects(renderPdf(PAGE, pdfOptions({ pdf: { pdfa: '9z' } })), (e) => e.status === 400 && /Unknown PDF\/A level/.test(e.message))
  // releases before 0.3.0
  process.env.TEMPLAITOR_A11Y_PDF = stub('old-a11y-pdf', 'echo "--root"')
  resetEngineCache()
  assert.equal(resolveEngine('a11y-pdf'), 'a11y-pdf')
  assert.throws(() => resolveEngine('a11y-pdf', ['pdfa']), (e) => e.status === 501 && /too old for PDF\/A .*0\.3\.0/.test(e.message))
  // without a11y-pdf
  process.env.TEMPLAITOR_A11Y_PDF = path.join(dir, 'missing')
  resetEngineCache()
  assert.throws(() => resolveEngine(null, ['pdfa']), (e) => e.status === 501 && /No installed PDF engine writes PDF\/A/.test(e.message))
})

// ── The real engines ──
test('a11y-pdf: a PDF with text missing is an error that says which text', async (t) => {
  if (process.platform === 'win32') return t.skip('the stand-in engine is a shell script')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-lost-'))
  const saved = process.env.TEMPLAITOR_A11Y_PDF
  t.after(() => {
    if (saved == null) delete process.env.TEMPLAITOR_A11Y_PDF; else process.env.TEMPLAITOR_A11Y_PDF = saved
    resetEngineCache()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  // writes the PDF, as `--allow-inaccessible` asks for, and reports what it lacks
  const bin = path.join(dir, 'a11y-pdf')
  const lost = ['Concept', 'Price', 'Paper', '100', 'VAT', 'Total']
  fs.writeFileSync(bin, `#!/bin/sh\n[ "$1" = render ] && [ "$3" = --output ] || { echo --root; exit 0; }\necho %PDF > "$4"\necho '${JSON.stringify({ lost_text: lost })}'\nexit 1\n`)
  fs.chmodSync(bin, 0o755)
  process.env.TEMPLAITOR_A11Y_PDF = bin
  resetEngineCache()
  await assert.rejects(renderPdf('<p>x</p>', pdfOptions({}), { engine: 'a11y-pdf' }),
    (e) => e.status === 422 && /left text out of the PDF.*"Concept", "Price", "Paper", "100", "VAT" and 1 more/.test(e.message))
})

const help = spawnSync(process.env.TEMPLAITOR_A11Y_PDF || 'a11y-pdf', ['render', '--help'], { encoding: 'utf8' })
const current = help.status === 0 && help.stdout.includes('--pdf-a')
const has = (id, profile) => listValidators().some(v => v.id === id && v.available && v.profiles.includes(profile))
const compliant = async (pdf, validator, flavour) => {
  const v = await validatePdf(pdf, { validator, flavour })
  assert.ok(v.compliant, `${validator} ${flavour}: ${v.rules.map(r => `${r.id}: ${r.description}`).join('\n')}`)
}

test('a11y-pdf: PDF/A-3 with a fillable form and an attached file', { skip: !current && 'a11y-pdf 0.3.0 or later is not installed', timeout: 240000 }, async () => {
  const o = pdfOptions({ pdf: { pdfa: '3a', fillable: true, attachments: [{ file: 'sales data.csv', description: 'The figures' }] } })
  const { pdf, engine, notes } = await renderPdf(injectPrintCss(PAGE, o), o, { staticDir })
  assert.equal(engine, 'a11y-pdf')
  assert.deepEqual(notes, [])
  await compliant(pdf, 'a11y-pdf', 'ua1')
  for (const flavour of ['ua1', '3a']) if (has('verapdf', flavour)) await compliant(pdf, 'verapdf', flavour)
  // PDF/A-2 allows no attachments: an error with the reason, not another kind of file
  const two = { ...o, pdfa: '2b' }
  await assert.rejects(renderPdf(injectPrintCss(PAGE, two), two, { staticDir }), (e) => e.status === 422 && /cannot be PDF\/A-2b: .*attachments/.test(e.message))
  // the file says it is PDF/UA-1, so it is not PDF/UA-2
  const v = await validatePdf(pdf, { validator: 'a11y-pdf', flavour: 'ua2' })
  assert.equal(v.compliant, false)
  assert.equal(v.rules[0].specification, 'ISO 14289-2:2024')
})

test('WeasyPrint: an attached file keeps the document PDF/UA-1', { skip: !engineAvailable('weasyprint') && 'WeasyPrint is not installed', timeout: 240000 }, async () => {
  const o = pdfOptions({ pdf: { attachments: [{ file: 'sales data.csv', description: 'The figures' }] } })
  const html = injectPrintCss(PAGE.replace(/<form>.*<\/form>/, '<p>Sales</p>'), o)
  const { pdf } = await renderPdf(html, o, { staticDir, engine: 'weasyprint' })
  assert.ok(pdf.toString('latin1').includes('/EmbeddedFile'), 'the file is in the PDF')
  if (has('a11y-pdf', 'ua1')) await compliant(pdf, 'a11y-pdf', 'ua1')
  if (has('verapdf', 'ua1')) await compliant(pdf, 'verapdf', 'ua1')
})
