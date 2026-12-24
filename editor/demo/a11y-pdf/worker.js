// Module worker with the a11y-pdf renderer and checker (WebAssembly). Each one loads on its first use.
import { createRenderer } from '@a11y-pdf/render-wasm'
import { createChecker } from '@a11y-pdf/checker'

let renderer = null
let checker = null
let nextLoad = 0
const loads = new Map() // resources asked to the page → resolve

self.addEventListener('message', async ({ data: m }) => {
  if (m.type === 'loaded') {
    loads.get(m.load)?.(m.data)
    loads.delete(m.load)
    return
  }
  try {
    if (m.type === 'render') {
      const fetch = (url) => new Promise((resolve) => {
        loads.set(++nextLoad, resolve)
        self.postMessage({ id: m.id, load: nextLoad, url })
      })
      const { pdf, report } = await (await (renderer ??= createRenderer())).render(m.input, { ...m.options, fetch })
      self.postMessage({ id: m.id, result: { pdf, report } }, [pdf.buffer])
    } else {
      self.postMessage({ id: m.id, result: await (await (checker ??= createChecker())).check(m.input, m.options) })
    }
  } catch (err) {
    self.postMessage({ id: m.id, error: String(err?.message ?? err) })
  }
})
