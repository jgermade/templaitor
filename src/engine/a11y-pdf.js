// PDF/UA-1 validation with the checker of a11y-pdf (https://github.com/jgermade/a11y-pdf): a single native
// binary, with the rules of the veraPDF PDF/UA-1 profile and parity with PAC. Found as:
//   1. TEMPLAITOR_A11Y_PDF: path to the a11y-pdf executable
//   2. `a11y-pdf` in the PATH
//
// `a11y-pdf check --format json file.pdf` exits 0 (no rule fails), 1 (some rule fails) or 2 (unreadable file).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { run } from './pdf.js'

let cached = null

/** How to run a11y-pdf here: { kind: 'binary', cmd, label } or null */
export function a11yPdfRunner() {
  if (cached !== null) return cached || null
  for (const cmd of [process.env.TEMPLAITOR_A11Y_PDF, 'a11y-pdf'].filter(Boolean)) {
    const r = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 15000 })
    if (r.status === 0) return (cached = { kind: 'binary', cmd, label: String(r.stdout).trim().split('\n')[0] || 'a11y-pdf' })
  }
  cached = false
  return null
}

export function resetA11yPdfCache() { cached = null }

/** Validates a PDF (Buffer) against PDF/UA-1 → the same summary as veraPDF's (see validate.js) */
export async function validateWithA11yPdf(pdf, { hints = {} } = {}) {
  const runner = a11yPdfRunner()
  if (!runner) {
    const err = new Error('a11y-pdf is not available: build it (cargo install --git https://github.com/jgermade/a11y-pdf a11y-pdf-cli) or set TEMPLAITOR_A11Y_PDF')
    err.status = 501
    throw err
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-a11y-pdf-'))
  try {
    const file = path.join(dir, 'document.pdf')
    fs.writeFileSync(file, pdf)
    const { stdout, stderr, code } = await run(runner.cmd, ['check', '--format', 'json', file], 180000)
    if (code !== 0 && code !== 1) {
      throw Object.assign(new Error(`a11y-pdf could not read the PDF (${code}): ${stderr.trim().split('\n').slice(0, 3).join(' ')}`), { status: 500 })
    }
    let report
    try {
      report = JSON.parse(stdout)
    } catch {
      throw Object.assign(new Error(`a11y-pdf returned no report (${code}): ${stderr.trim().split('\n').slice(-3).join(' ')}`), { status: 500 })
    }
    return summarizeA11yPdf(report, runner.label, hints)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * a11y-pdf report → validation summary. Rule ids `ua1-7.1-3` become `7.1-3` (veraPDF's), so the hints are
 * shared. `needs-review` results (human judgment, e.g. the quality of alternate text) do not fail the
 * validation: they are listed in `review`.
 */
export function summarizeA11yPdf(report, label = 'a11y-pdf', hints = {}) {
  const results = Array.isArray(report?.results) ? report.results : []
  const failed = results.filter(r => r.outcome === 'fail')
  const toRule = (r) => {
    const m = /^ua1-(.+)-(\d+)$/.exec(r.rule || '')
    const id = m ? `${m[1]}-${m[2]}` : String(r.rule)
    return {
      specification: 'ISO 14289-1:2014',
      clause: m ? m[1] : r.clause,
      test: m ? m[2] : null,
      id,
      checks: (r.findings || []).length || 1,
      description: r.summary,
      hint: hints[id] || null,
      matterhorn: r.matterhorn || [],
      findings: (r.findings || []).slice(0, 20).map(f => ({ message: f.message, page: f.page != null ? f.page + 1 : null, path: f.struct_path ?? null })),
    }
  }
  return {
    validator: label,
    profile: `${report?.standard || 'PDF/UA-1'} (a11y-pdf)`,
    compliant: failed.length === 0, // the same verdict as `a11y-pdf check` (its exit code)
    passedRules: results.filter(r => r.outcome === 'pass').length,
    failedRules: failed.length,
    failedChecks: failed.reduce((n, r) => n + ((r.findings || []).length || 1), 0),
    rules: failed.map(toRule),
    review: results.filter(r => r.outcome === 'needs-review').map(toRule),
  }
}
