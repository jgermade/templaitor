// Web fonts for PDF engines that do not fetch them: a11y-pdf never reads the network, and the hosted service's
// sandbox lets the other engines read only `data:` URLs and the static directory. Style sheets linked from an
// allowed host (Google Fonts by default) are downloaded here, their fonts embedded as `data:` URLs, and the
// result put in a <style> element in place of the <link> / @import.
//
// Only https, only the listed hosts (exact names), no redirects, size and time limits. Downloads are kept in
// memory for the life of the process, failures for a short while.

export const DEFAULT_FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com']

const MAX_CSS_BYTES = 512 * 1024
const MAX_FONT_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = 10000
const FAILURE_TTL_MS = 60000
const MAX_CACHE = 200

// url → { at, value: Promise<string|null> } (CSS with embedded fonts, or a data: URL for a font)
const cache = new Map()
export function resetWebFontCache() { cache.clear() }

/** The configured hosts: a list (or comma-separated string); false, 'none' or [] turn the download off */
export function fontHosts(value) {
  if (value === undefined || value === null || value === true) return DEFAULT_FONT_HOSTS
  if (value === false) return []
  const list = (Array.isArray(value) ? value : String(value).split(','))
    .map(h => String(h).trim().toLowerCase()).filter(Boolean)
  return list.length === 1 && list[0] === 'none' ? [] : list
}

function allowedUrl(url, hosts) {
  try {
    const u = new URL(url.startsWith('//') ? `https:${url}` : url)
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && hosts.includes(u.hostname.toLowerCase()) ? u.href : null
  } catch { return null }
}

async function download(url, maxBytes, fetchImpl) {
  const res = await fetchImpl(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    // Google Fonts serves TrueType to clients it does not recognise as browsers (WOFF2 to browsers):
    // every engine reads it (a11y-pdf before 0.1.1 did not read WOFF2)
    headers: { 'User-Agent': 'templaitor' },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const length = Number(res.headers.get('content-length'))
  if (length > maxBytes) throw new Error('too large')
  const body = Buffer.from(await res.arrayBuffer())
  if (body.length > maxBytes) throw new Error('too large')
  return { body, type: String(res.headers.get('content-type') || '').split(';')[0].trim() }
}

function cached(url, load) {
  const hit = cache.get(url)
  if (hit && (hit.ok !== false || Date.now() - hit.at < FAILURE_TTL_MS)) return hit.value
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value)
  const entry = { at: Date.now(), ok: undefined, value: null }
  entry.value = load().then(v => { entry.ok = true; return v }, (err) => { entry.ok = false; throw err })
  cache.set(url, entry)
  return entry.value
}

function fontMime(body, type) {
  const magic = body.subarray(0, 4).toString('latin1')
  if (magic === 'wOF2') return 'font/woff2'
  if (magic === 'wOFF') return 'font/woff'
  if (magic === 'OTTO') return 'font/otf'
  if (magic === '\0\x01\0\0' || magic === 'true') return 'font/ttf'
  if (magic === 'ttcf') return 'font/collection'
  return type || 'application/octet-stream'
}

/** A style sheet of an allowed host with its url()s of allowed hosts embedded as data: URLs */
function styleSheet(url, hosts, fetchImpl, notes) {
  return cached(url, async () => {
    const { body } = await download(url, MAX_CSS_BYTES, fetchImpl)
    let css = body.toString('utf8')
    const refs = new Set()
    css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (_, __, ref) => { refs.add(ref.trim()); return _ })
    const embedded = new Map()
    await Promise.all([...refs].map(async (ref) => {
      const abs = allowedUrl(new URL(ref, url).href, hosts)
      if (!abs) return
      try {
        embedded.set(ref, await cached(abs, async () => {
          const font = await download(abs, MAX_FONT_BYTES, fetchImpl)
          return `data:${fontMime(font.body, font.type)};base64,${font.body.toString('base64')}`
        }))
      } catch (err) {
        notes.push(`web font not downloaded: ${shorten(abs)} (${err.message})`)
      }
    }))
    css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, _q, ref) => embedded.has(ref.trim()) ? `url("${embedded.get(ref.trim())}")` : m)
    // a style sheet in a <style> element cannot @import more remote style sheets for these engines
    return css
  })
}

const shorten = (u) => (u.length > 80 ? `${u.slice(0, 80)}…` : u)
const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find(v => v !== undefined)
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")

/**
 * Replaces <link rel="stylesheet"> and @import of allowed hosts with <style> elements holding the style sheet
 * and its fonts as data: URLs. What cannot be downloaded stays as it was (the engine reports it).
 * Returns { html, notes } (`notes`: what could not be downloaded).
 */
export async function embedWebFonts(html, { hosts = DEFAULT_FONT_HOSTS, fetch: fetchImpl = globalThis.fetch } = {}) {
  const notes = []
  if (!hosts.length || !fetchImpl) return { html, notes }
  const sheets = new Map() // allowed URL → Promise<css|null>
  const sheet = (raw) => {
    const url = allowedUrl(decode(raw), hosts)
    if (!url) return null
    if (!sheets.has(url)) {
      sheets.set(url, styleSheet(url, hosts, fetchImpl, notes).catch((err) => {
        notes.push(`web font style sheet not downloaded: ${shorten(url)} (${err.message})`)
        return null
      }))
    }
    return url
  }

  const LINK = /<link\b[^>]*>/gi
  const IMPORT = /@import\s+(?:url\(\s*(['"]?)([^'")]+)\1\s*\)|(['"])([^'"]+)\3)[^;]*;/gi
  for (const tag of html.match(LINK) || []) {
    if (/\bstylesheet\b/i.test(attr(tag, 'rel') || '') && attr(tag, 'href')) sheet(attr(tag, 'href'))
  }
  for (const m of html.matchAll(IMPORT)) sheet(m[2] ?? m[4])
  if (!sheets.size) return { html, notes }

  const css = new Map()
  for (const [url, p] of sheets) css.set(url, await p)

  // each style sheet once: where it is first linked; later links and imports of it are dropped
  const done = new Set()
  const take = (raw) => {
    const url = allowedUrl(decode(raw), hosts)
    if (!url || css.get(url) == null) return null
    if (done.has(url)) return ''
    done.add(url)
    return css.get(url)
  }
  let out = html.replace(LINK, (tag) => {
    if (!/\bstylesheet\b/i.test(attr(tag, 'rel') || '') || !attr(tag, 'href')) return tag
    const text = take(attr(tag, 'href'))
    if (text === null) return tag
    const media = attr(tag, 'media')
    return text ? `<style${media ? ` media="${media}"` : ''}>${text.replace(/<\/style/gi, '<\\/style')}</style>` : ''
  })
  // @import must come first in a style sheet: the imported rules take its place, inside the same <style>
  out = out.replace(IMPORT, (m, _q, a, _q2, b) => {
    const text = take(a ?? b)
    return text === null ? m : text.replace(/<\/style/gi, '<\\/style')
  })
  return { html: out, notes }
}
