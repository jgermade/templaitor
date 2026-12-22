// PDF validation: which validator checks a PDF.
//
//   a11y-pdf  native binary, PDF/UA-1 (rules of the veraPDF profile, parity with PAC) and, since 0.3.0, PDF/UA-2 — see a11y-pdf.js
//   verapdf   the reference validator, PDF/UA and PDF/A (binary or Docker) — see verapdf.js
//
// Choice: `validator` option › TEMPLAITOR_PDF_VALIDATOR › `pdf.validator` in the config › auto. `auto` takes
// a11y-pdf for PDF/UA when it is installed, otherwise veraPDF (the only one for PDF/A).
// Both return the same summary:
//   { validator, profile, compliant, passedRules, failedRules, failedChecks, rules: [{ id, clause, test, checks,
//     description, hint }], review? (a11y-pdf: needs-review results, which do not fail) }

import { a11yPdfRunner, validateWithA11yPdf } from './a11y-pdf.js'
import { verapdfRunner, validateWithVerapdf, HINTS } from './verapdf.js'

export const VALIDATORS = ['a11y-pdf', 'verapdf']

/** Validators and whether they can run here → [{ id, label, available, profiles, install }] */
export function listValidators() {
  const a = a11yPdfRunner()
  const v = verapdfRunner()
  return [
    { id: 'a11y-pdf', label: a ? a.label : 'a11y-pdf', available: !!a, profiles: a?.standards ? ['ua1', 'ua2'] : ['ua1'],
      install: 'cargo install --git https://github.com/jgermade/a11y-pdf a11y-pdf-cli (or TEMPLAITOR_A11Y_PDF=/path/to/a11y-pdf)' },
    { id: 'verapdf', label: v ? v.label : 'veraPDF', available: !!v, profiles: ['ua1', 'ua2', '1a', '1b', '2a', '2b', '2u', '3a', '3b', '3u', '4'],
      install: 'https://verapdf.org/software/ or Docker (make verapdf)' },
  ]
}

export function normalizeValidator(value) {
  const v = String(value ?? 'auto').toLowerCase().replace(/^vera$/, 'verapdf').replace(/^a11ypdf$/, 'a11y-pdf')
  if (v !== 'auto' && !VALIDATORS.includes(v)) throw Object.assign(new Error(`Unknown PDF validator "${value}" (expected auto, ${VALIDATORS.join(' or ')})`), { status: 400 })
  return v
}

/** The validator that checks `flavour` (null when none is available) */
export function resolveValidator(choice, flavour = 'ua1') {
  const want = normalizeValidator(choice ?? process.env.TEMPLAITOR_PDF_VALIDATOR ?? 'auto')
  const list = listValidators()
  const usable = (id) => list.find(x => x.id === id && x.available && x.profiles.includes(flavour))
  if (want !== 'auto') {
    const x = list.find(v => v.id === want)
    if (!x.profiles.includes(flavour)) throw Object.assign(new Error(`${x.label} does not check the "${flavour}" profile (only ${x.profiles.join(', ')})`), { status: 400 })
    if (!x.available) throw Object.assign(new Error(`${x.label} is not available: ${x.install}`), { status: 501 })
    return want
  }
  return usable('a11y-pdf') ? 'a11y-pdf' : usable('verapdf') ? 'verapdf' : null
}

/**
 * Validates a PDF (Buffer) against PDF/UA-1 (`flavour: 'ua1'`) or another profile ('ua2'; with veraPDF, '2b', '3a'…).
 * `validator`: 'auto' (default) · 'a11y-pdf' · 'verapdf'.
 */
export async function validatePdf(pdf, { flavour = 'ua1', validator } = {}) {
  const id = resolveValidator(validator, flavour)
  if (!id) {
    const err = new Error(flavour === 'ua1'
      ? 'No PDF validator is available: install a11y-pdf (cargo install --git https://github.com/jgermade/a11y-pdf a11y-pdf-cli) or veraPDF (https://verapdf.org/software/, or Docker: make verapdf)'
      : `No available PDF validator checks the "${flavour}" profile: install veraPDF (https://verapdf.org/software/, or Docker: make verapdf)${flavour === 'ua2' ? ' or a11y-pdf 0.3.0 or later' : ''}`)
    err.status = 501
    throw err
  }
  return id === 'a11y-pdf' ? validateWithA11yPdf(pdf, { flavour, hints: HINTS }) : validateWithVerapdf(pdf, { flavour })
}
