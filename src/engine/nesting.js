// Limit of nested elements. The HTML libraries (html-to-text, htmlparser2, and cheerio inside MJML) take quadratic
// time or overflow the stack with very deep documents, and while they work the service answers nobody. An email
// has some tens of levels; those libraries work up to about 1500.
import { Parser } from 'htmlparser2'

export const MAX_DEPTH = 500

function check(source, options, counts) {
  let depth = 0
  const parser = new Parser({
    onopentagname(name) {
      if (counts(name) && ++depth > MAX_DEPTH) throw Object.assign(new Error(`The document has more than ${MAX_DEPTH} nested elements: close the tags left open`), { status: 422 })
    },
    onclosetag(name) { if (counts(name)) depth-- },
  }, options)
  parser.end(source)
}

/** Throws (422) when `html` is nested too deep. Stops there, so it is fast whatever the document is */
export const checkNesting = (html) => check(String(html), {}, () => true)

/** The same for MJML: `<mj-image />` closes itself, but `<div />` does not (it is HTML inside MJML) */
export function checkMjmlNesting(mjml) {
  const isMjml = (name) => name.startsWith('mj')
  check(mjml, { recognizeSelfClosing: true }, () => true)
  check(mjml, {}, name => !isMjml(name))
}
