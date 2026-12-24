// Images of the static folder in the hosted editor's canvas (editor/src/lib/static-images.js)
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('static images are inlined with the session of the editor; the ones that cannot be read stay', async (t) => {
  const { fetch, FileReader } = globalThis
  t.after(() => { Object.assign(globalThis, { fetch, FileReader }) })
  const asked = []
  globalThis.fetch = async (url) => {
    asked.push(url)
    if (url.endsWith('missing.png')) return new Response('{}', { status: 404 })
    return new Response('img', { headers: { 'Content-Type': 'image/png' } })
  }
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`
      this.onload()
    }
  }
  const { inlineStaticImages } = await import('../editor/src/lib/static-images.js')
  const data = 'data:image/png;base64,aW1n'
  const html = `<img src="/static/a.png"><td style="background:url('/static/sub/b.png')"></td><img src="/static/a.png"><img src="/static/missing.png"><img src="https://cdn.example.com/static/c.png">`
  assert.equal(await inlineStaticImages(html),
    `<img src="${data}"><td style="background:url('${data}')"></td><img src="${data}"><img src="/static/missing.png"><img src="https://cdn.example.com/static/c.png">`)
  assert.deepEqual(asked.sort(), ['static/a.png', 'static/missing.png', 'static/sub/b.png'])
  await inlineStaticImages('<img src="/static/a.png">')
  assert.equal(asked.length, 3) // cached
  assert.equal(await inlineStaticImages('<p>plain</p>'), '<p>plain</p>')
})
