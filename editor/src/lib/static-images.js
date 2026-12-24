// Images of the project's static folder inside the canvas. The canvas is a sandboxed iframe (opaque origin):
// its requests carry no session cookie, so the hosted service refuses `/static/…`. The editor fetches those
// images itself (it does have the session) and hands them over as data: URLs.
import { staticUrl } from './host.js'

const STATIC_RE = /(^|["'(\s,=])\/static\/([^"')\s?#,<>&]+)/g
const cache = new Map() // path → data: URL

const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(reader.result)
  reader.onerror = () => reject(reader.error)
  reader.readAsDataURL(blob)
})

async function load(path) {
  if (cache.has(path)) return
  try {
    const res = await fetch(staticUrl(path))
    if (!res.ok) return // left as it was: shown as a broken image, tried again on the next update
    const blob = await res.blob()
    if (blob.type.startsWith('image/')) cache.set(path, await toDataUrl(blob))
  } catch {}
}

/** `html` with its `/static/…` images as data: URLs (those that cannot be read stay as they are) */
export async function inlineStaticImages(html) {
  const paths = new Set([...html.matchAll(STATIC_RE)].map(m => m[2]))
  if (!paths.size) return html
  await Promise.all([...paths].map(load))
  return html.replace(STATIC_RE, (m, pre, path) => (cache.has(path) ? pre + cache.get(path) : m))
}
