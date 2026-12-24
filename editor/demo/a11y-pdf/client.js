// The page's side of the a11y-pdf worker. The worker (and with it the WebAssembly modules and the fonts, several
// MB) starts with the first PDF, not with the demo.
import { version } from '@a11y-pdf/version'

let worker = null
let next = 0
const waiting = new Map() // id → { resolve, reject, fetch }

function stop(message) {
  worker?.terminate()
  worker = null // the next call starts another one
  for (const w of waiting.values()) w.reject(new Error(message))
  waiting.clear()
}

function start() {
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  w.addEventListener('message', async ({ data: m }) => {
    const call = waiting.get(m.id)
    if (!call) return
    if (m.load) return w.postMessage({ type: 'loaded', load: m.load, data: await call.fetch(m.url).catch(() => null) })
    waiting.delete(m.id)
    if (m.error === undefined) return call.resolve(m.result)
    call.reject(new Error(m.error))
    // a module or a font that did not download would be remembered as failed: start again next time
    if (!waiting.size) stop(m.error)
  })
  w.addEventListener('error', (e) => stop(e.message || 'the WebAssembly worker could not start'))
  return w
}

function call(type, input, { fetch, ...options }) {
  worker ??= start()
  const id = ++next
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject, fetch })
    worker.postMessage({ type, id, input, options })
  })
}

/** The backend of cli.js, or null when the demo was built without the WebAssembly packages */
export const backend = version && {
  version,
  render: (html, options) => call('render', html, options),
  check: (pdf, options) => call('check', pdf, options),
}
