// Very deep documents are refused at once instead of blocking the service.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { convert } from 'html-to-text'
import mjml2html from 'mjml'
import { MAX_DEPTH, checkMjmlNesting, checkNesting } from '../src/engine/nesting.js'

const deep = (n, tag = '<div>') => tag.repeat(n)
const refused = (e) => e.status === 422 && /nested elements/.test(e.message)

test('nesting: refuses deep documents quickly', () => {
  const t = performance.now()
  assert.throws(() => checkNesting(deep(1e6)), refused)
  // in HTML, `<div/>` is not closed
  assert.throws(() => checkNesting(deep(1e6, '<div/>')), refused)
  assert.throws(() => checkMjmlNesting(`<mjml><mj-body><mj-text>${deep(1e6, '<div/>')}`), refused)
  assert.throws(() => checkMjmlNesting(deep(1e6, '<mj-wrapper>')), refused)
  assert.ok(performance.now() - t < 2000, 'stops at the limit')
})

test('nesting: long documents are fine, and the limit is within what the libraries take', async () => {
  checkNesting('<p>x<br><img src="a">'.repeat(5000)) // `<p>` closes the previous one
  checkNesting('<table><tr><td>x<li>y'.repeat(20))
  checkMjmlNesting(`<mjml><mj-body><mj-section><mj-column>${'<mj-image src="a" /><mj-text>x<br/></mj-text>'.repeat(5000)}</mj-column></mj-section></mj-body></mjml>`)
  const html = `${deep(MAX_DEPTH - 1)}x${'</div>'.repeat(MAX_DEPTH - 1)}`
  checkNesting(html)
  assert.equal(convert(html), 'x')
  assert.match((await mjml2html(`<mjml><mj-body><mj-section><mj-column><mj-text>${html}</mj-text></mj-column></mj-section></mj-body></mjml>`)).html, /x/)
})
