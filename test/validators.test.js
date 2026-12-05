import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { summarizeA11yPdf, resetA11yPdfCache, a11yPdfRunner } from '../src/engine/a11y-pdf.js'
import { resetVerapdfCache } from '../src/engine/verapdf.js'
import { listValidators, resolveValidator, normalizeValidator, validatePdf } from '../src/engine/validate.js'
import { closePdfBrowser, listEngines, setFontFetch } from '../src/engine/pdf.js'
import { loadProject, readTemplate } from '../src/engine/project.js'

// web fonts are not downloaded in tests (test/web-fonts.test.js covers the download)
setFontFetch(async () => { throw new Error('no network in tests') })

const DEMO = path.resolve(import.meta.dirname, '../examples/demo')
after(() => closePdfBrowser())

// A report as `a11y-pdf check --format json` writes it (abridged)
const REPORT = {
  standard: 'PDF/UA-1',
  results: [
    { rule: 'ua1-7.1-3', clause: '7.1', summary: 'Content is tagged or an artifact', matterhorn: ['01-005'], severity: 'error', outcome: 'fail', checked: 12,
      findings: [{ message: 'Untagged content', page: 0, struct_path: 'Document/P' }, { message: 'Untagged content', page: 1 }] },
    { rule: 'ua1-7.2-34', clause: '7.2', summary: 'Natural language is declared', severity: 'error', outcome: 'pass', checked: 4 },
    { rule: 'ua1-7.3-1', clause: '7.3', summary: 'Figures have alternate text', severity: 'error', outcome: 'needs-review', checked: 1 },
    { rule: 'ua1-7.18.5-1', clause: '7.18.5', summary: 'Links are tagged', severity: 'error', outcome: 'not-applicable', checked: 0 },
  ],
  diagnostics: [],
}

test('a11y-pdf: its report maps to the validation summary (rule ids, hints, review)', () => {
  const v = summarizeA11yPdf(REPORT, 'a11y-pdf 0.1.0', { '7.1-3': 'A hint' })
  assert.equal(v.validator, 'a11y-pdf 0.1.0')
  assert.equal(v.compliant, false)
  assert.equal(v.passedRules, 1)
  assert.equal(v.failedRules, 1)
  assert.equal(v.failedChecks, 2)
  assert.deepEqual(v.rules.map(r => [r.id, r.clause, r.test, r.checks, r.hint]), [['7.1-3', '7.1', '3', 2, 'A hint']])
  assert.deepEqual(v.rules[0].findings[0], { message: 'Untagged content', page: 1, path: 'Document/P' })
  // needs-review does not fail the validation
  assert.deepEqual(v.review.map(r => r.id), ['7.3-1'])
  const ok = summarizeA11yPdf({ ...REPORT, results: REPORT.results.filter(r => r.outcome !== 'fail') })
  assert.equal(ok.compliant, true)
})

test('validators: choice (auto, a11y-pdf, verapdf), profiles and errors — with a stand-in a11y-pdf', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-fake-a11y-pdf-'))
  const bin = path.join(dir, 'a11y-pdf')
  // a stand-in binary: --version, and `check --format json <file>` answering the report above (exit 1: a rule fails)
  fs.writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "a11y-pdf 0.1.0"; exit 0; fi\n` +
    `[ -f "$4" ] || { echo "cannot read" >&2; exit 2; }\ncat <<'JSON'\n${JSON.stringify(REPORT)}\nJSON\nexit 1\n`)
  fs.chmodSync(bin, 0o755)
  const env = { A: process.env.TEMPLAITOR_A11Y_PDF, V: process.env.TEMPLAITOR_VERAPDF, P: process.env.TEMPLAITOR_PDF_VALIDATOR }
  process.env.TEMPLAITOR_A11Y_PDF = bin
  process.env.TEMPLAITOR_VERAPDF = path.join(dir, 'missing-verapdf')
  delete process.env.TEMPLAITOR_PDF_VALIDATOR
  resetA11yPdfCache()
  resetVerapdfCache()
  t.after(() => {
    for (const [k, v] of [['TEMPLAITOR_A11Y_PDF', env.A], ['TEMPLAITOR_VERAPDF', env.V], ['TEMPLAITOR_PDF_VALIDATOR', env.P]]) {
      if (v == null) delete process.env[k]; else process.env[k] = v
    }
    resetA11yPdfCache()
    resetVerapdfCache()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  assert.equal(a11yPdfRunner().label, 'a11y-pdf 0.1.0')
  assert.equal(listValidators().find(v => v.id === 'a11y-pdf').available, true)
  const veraHere = listValidators().find(v => v.id === 'verapdf').available // (Docker image, when pulled)
  assert.equal(resolveValidator('auto'), 'a11y-pdf')
  assert.equal(resolveValidator(undefined), 'a11y-pdf')
  // other profiles (PDF/A) are veraPDF's only
  assert.equal(resolveValidator('auto', '2b'), veraHere ? 'verapdf' : null)
  assert.throws(() => resolveValidator('a11y-pdf', '2b'), /does not check the "2b" profile/)
  if (!veraHere) assert.throws(() => resolveValidator('verapdf'), (e) => e.status === 501)
  assert.throws(() => normalizeValidator('pac'), /Unknown PDF validator/)
  assert.equal(normalizeValidator('veraPDF'), 'verapdf')

  const v = await validatePdf(Buffer.from('%PDF-1.7\n'), { validator: 'a11y-pdf' })
  assert.equal(v.validator, 'a11y-pdf 0.1.0')
  assert.equal(v.compliant, false)
  assert.equal(v.rules[0].hint, 'Some content is neither tagged nor marked as an artifact (usually headers/footers or decoration the engine does not tag).')
  // TEMPLAITOR_PDF_VALIDATOR is the default when no validator is given
  process.env.TEMPLAITOR_PDF_VALIDATOR = 'a11y-pdf'
  assert.equal(resolveValidator(undefined), 'a11y-pdf')
})

// The real a11y-pdf (TEMPLAITOR_A11Y_PDF or in the PATH) with a PDF/UA engine: the demo invoice is PDF/UA-1
const real = spawnSync(process.env.TEMPLAITOR_A11Y_PDF || 'a11y-pdf', ['--version'], { encoding: 'utf8' }).status === 0
const uaEngine = listEngines().find(e => e.available && e.pdfua)
test('a11y-pdf: the demo invoice rendered by a PDF/UA engine passes', { skip: (!real && 'a11y-pdf is not installed') || (!uaEngine && 'no PDF/UA engine (WeasyPrint, Prince)'), timeout: 120000 }, async () => {
  resetA11yPdfCache()
  const { renderDraftPdf } = await import('../src/engine/pipeline.js')
  const project = loadProject(DEMO)
  const tpl = readTemplate(project, 'documents/invoice')
  const { pdf } = await renderDraftPdf(project, { ...tpl, langKey: 'es' }, { engine: uaEngine.id })
  const v = await validatePdf(pdf, { validator: 'a11y-pdf' })
  assert.ok(v.compliant, v.rules.map(r => `${r.id}: ${r.description}`).join('\n'))
})
