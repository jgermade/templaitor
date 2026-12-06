// PDF templates: page options, print HTML and rendering engines.
//
// A template is a PDF document when its frontmatter has `format: pdf`:
//
//   ---
//   format: pdf
//   layout: document.layout.mjml
//   pdf:
//     engine: weasyprint    # optional: weasyprint · prince · a11y-pdf · chromium · auto
//     size: A4              # A4 · A5 · A3 · Letter · Legal
//     orientation: portrait # portrait · landscape
//     margin: 15mm          # or { top, right, bottom, left }
//     header: ""            # header text ({page}, {pages}, {title})
//     footer: "{page} / {pages}"
//   ---
//
// The compiled HTML is the same for every engine: it uses standard paged-media
// CSS (@page with margin boxes for header/footer), understood by WeasyPrint,
// Prince, a11y-pdf and Chromium ≥ 131. Compilation still produces Jinja2 HTML; the PDF is
// generated from the HTML once rendered with data.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { embedWebFonts, DEFAULT_FONT_HOSTS } from './web-fonts.js'

const require = createRequire(import.meta.url)

export const PAGE_SIZES = { A3: [297, 420], A4: [210, 297], A5: [148, 210], Letter: [215.9, 279.4], Legal: [215.9, 355.6] }

export function isPdf(meta) {
  return String(meta?.format || '').toLowerCase() === 'pdf'
}

/** Normalizes the frontmatter `pdf:` options */
export function pdfOptions(meta = {}) {
  const o = meta.pdf || {}
  const size = PAGE_SIZES[o.size] ? o.size : 'A4'
  const m = typeof o.margin === 'object' && o.margin ? o.margin : { top: o.margin, right: o.margin, bottom: o.margin, left: o.margin }
  const def = o.margin && typeof o.margin !== 'object' ? String(o.margin) : '15mm'
  const margin = { top: m.top || def, right: m.right || def, bottom: m.bottom || def, left: m.left || def }
  // headers/footers need room
  if (o.header && !(typeof o.margin === 'object' && o.margin.top)) margin.top = '22mm'
  if (o.footer && !(typeof o.margin === 'object' && o.margin.bottom)) margin.bottom = '20mm'
  return {
    engine: o.engine ? String(o.engine).toLowerCase() : null,
    size,
    landscape: o.orientation === 'landscape',
    margin,
    header: o.header ? String(o.header) : '',
    footer: o.footer ? String(o.footer) : '',
  }
}

/** Usable page width in px (96 dpi) for the <mj-body> of document layouts */
export function contentWidthPx(opts) {
  const [w, h] = PAGE_SIZES[opts.size]
  const width = opts.landscape ? h : w
  return Math.floor(((width - toMm(opts.margin.left) - toMm(opts.margin.right)) / 25.4) * 96)
}

function toMm(v) {
  const m = String(v).trim().match(/^([\d.]+)\s*(mm|cm|in|px)?$/)
  if (!m) return 15
  const n = Number(m[1])
  return { mm: n, cm: n * 10, in: n * 25.4, px: (n / 96) * 25.4 }[m[2] || 'mm']
}

// ── Print HTML ────────────────────────────────────────────────

/** CSS content of a margin box: "Page {page} / {pages}" → "Page " counter(page) " / " counter(pages) */
export function marginBoxContent(text, title = '') {
  const str = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')}"`
  const parts = []
  let rest = String(text)
  const re = /\{(page|pages|title)\}/
  let m
  while ((m = rest.match(re))) {
    if (m.index) parts.push(str(rest.slice(0, m.index)))
    parts.push(m[1] === 'title' ? str(title) : `counter(${m[1]})`)
    rest = rest.slice(m.index + m[0].length)
  }
  if (rest) parts.push(str(rest))
  return parts.join(' ') || '""'
}

/** Print CSS injected into the compiled HTML */
export function printCss(opts, { title = '', mediaRules = '', fontFamily = '' } = {}) {
  const { top, right, bottom, left } = opts.margin
  // header and footer in the document's font (a11y-pdf has no Helvetica or Arial: it would fall back to Noto)
  const band = `font: 9px ${fontFamily || DEFAULT_BAND_FONT}; color: #4b5563;`
  const boxes = [
    opts.header ? `@top-center { content: ${marginBoxContent(opts.header, title)}; ${band} }` : '',
    opts.footer ? `@bottom-center { content: ${marginBoxContent(opts.footer, title)}; ${band} }` : '',
  ].filter(Boolean).join(' ')
  return [
    `@page { size: ${opts.size} ${opts.landscape ? 'landscape' : 'portrait'}; margin: ${top} ${right} ${bottom} ${left}; ${boxes} }`,
    'html, body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }',
    'body { margin: 0 !important; }',
    '.tpl-page-break { page-break-after: always; break-after: page; height: 0; }',
    'table, tr, img { page-break-inside: avoid; break-inside: avoid; }',
    // MJML layout tables take the full width in every engine
    'table[width="100%"] { width: 100% !important; }',
    // column rules MJML puts in @media screen: on paper they always apply
    mediaRules,
  ].filter(Boolean).join('\n')
}

const DEFAULT_BAND_FONT = 'Helvetica, Arial, sans-serif'

/**
 * The font family most used in the body's inline styles (MJML writes `<mj-all font-family>` and each text's
 * font there), or '' when there is none or it holds anything but family names
 */
export function documentFontFamily(html) {
  const body = html.slice(Math.max(0, html.search(/<body[\s>]/i)))
  const counts = new Map()
  for (const m of body.matchAll(/font-family\s*:\s*([^;"<>]+)/gi)) {
    const family = m[1].replace(/&quot;|&#39;/g, "'").replace(/\s*!important\s*$/i, '').replace(/\s+/g, ' ').trim()
    if (family) counts.set(family, (counts.get(family) || 0) + 1)
  }
  let best = ''
  let n = 0
  for (const [family, c] of counts) if (c > n) { best = family; n = c }
  // family names, quoted names and commas only: it goes into a CSS declaration
  return /^[\w\s,'-]+$/.test(best) && !/^(inherit|initial|unset|revert)$/i.test(best) ? best : ''
}

/** Extracts the content of MJML desktop @media blocks (min-width:480px) */
function desktopMediaRules(html) {
  const out = []
  const re = /@media only screen and \(min-width:\s*480px\)\s*\{/g
  let m
  while ((m = re.exec(html))) {
    let i = m.index + m[0].length
    let depth = 1
    const start = i
    while (depth && i < html.length) {
      if (html[i] === '{') depth++
      else if (html[i] === '}') depth--
      i++
    }
    out.push(html.slice(start, i - 1).trim())
  }
  return out.join('\n')
}

export function injectPrintCss(html, opts, { title = '' } = {}) {
  const css = printCss(opts, { title, mediaRules: desktopMediaRules(html), fontFamily: documentFontFamily(html) })
  return html
    .replace('</head>', `<style type="text/css" data-tpl-print>\n${css}\n</style>\n</head>`)
    // the "email" role added by MJML does not apply to a document
    .replace(/\saria-roledescription="email"/, '')
    .replace(/(<div[^>]*?)\srole="article"/, '$1 role="document"')
}

// ── Engines ───────────────────────────────────────────────────

/**
 * PDF engines, in order of preference for accessibility (PDF/UA-1):
 * - weasyprint: free (BSD), produces PDF/UA-1 (`--pdf-variant pdf/ua-1`).
 * - prince: commercial, the PDF/UA reference (`--pdf-profile=PDF/UA-1`).
 * - a11y-pdf: free (MIT), one native binary; PDF/UA-1 by construction (it reports what keeps a document
 *   from it). Its CSS support is younger than WeasyPrint's.
 * - chromium: tags the PDF but does not meet PDF/UA-1 (metadata, artifacts, links).
 */
export const PDF_ENGINES = {
  weasyprint: {
    label: 'WeasyPrint', pdfua: true, license: 'Free (BSD)',
    install: 'pip install weasyprint  (≥ 58)',
    bin: () => process.env.TEMPLAITOR_WEASYPRINT || 'weasyprint',
  },
  prince: {
    label: 'Prince', pdfua: true, license: 'Commercial',
    install: 'https://www.princexml.com/download/',
    bin: () => process.env.TEMPLAITOR_PRINCE || 'prince',
  },
  'a11y-pdf': {
    label: 'a11y-pdf', pdfua: true, license: 'Free (MIT)',
    install: 'cargo install --git https://github.com/jgermade/a11y-pdf a11y-pdf-cli  (≥ 0.1.0), or TEMPLAITOR_A11Y_PDF=/path',
    bin: () => process.env.TEMPLAITOR_A11Y_PDF || 'a11y-pdf',
  },
  chromium: {
    label: 'Chromium (Playwright)', pdfua: false, license: 'Free (Apache 2.0)',
    install: 'npm i -D playwright && npx playwright install chromium',
  },
}

export const ENGINE_ORDER = ['weasyprint', 'prince', 'a11y-pdf', 'chromium']

const availability = new Map()

export function engineAvailable(id) {
  if (!availability.has(id)) {
    let ok = false
    if (id === 'chromium') {
      try { loadPlaywright(); ok = true } catch {}
    } else if (id === 'a11y-pdf') {
      // `render --root` and `--format json` arrived in 0.1.0
      const r = spawnSync(PDF_ENGINES[id].bin(), ['render', '--help'], { encoding: 'utf8', timeout: 15000 })
      ok = r.status === 0 && String(r.stdout).includes('--root')
    } else if (PDF_ENGINES[id]) {
      ok = spawnSync(PDF_ENGINES[id].bin(), ['--version'], { stdio: 'ignore', timeout: 15000 }).status === 0
    }
    availability.set(id, ok)
  }
  return availability.get(id)
}

/** Forgets which engines are installed (tests, or after installing one) */
export function resetEngineCache() { availability.clear() }

export function listEngines() {
  return ENGINE_ORDER.map(id => ({ id, ...PDF_ENGINES[id], bin: undefined, available: engineAvailable(id) }))
}

/** Effective engine: the requested one (if available) or the first available in accessibility order */
export function resolveEngine(requested) {
  const want = String(requested || process.env.TEMPLAITOR_PDF_ENGINE || 'auto').toLowerCase()
  if (want !== 'auto') {
    if (!PDF_ENGINES[want]) throw httpErr(400, `Unknown PDF engine: ${want} (use ${ENGINE_ORDER.join(', ')} or auto)`)
    if (!engineAvailable(want)) throw httpErr(501, `The ${PDF_ENGINES[want].label} engine is not installed: ${PDF_ENGINES[want].install}`)
    return want
  }
  const found = ENGINE_ORDER.find(engineAvailable)
  if (!found) throw httpErr(501, `No PDF engine is installed. Recommended (PDF/UA): ${PDF_ENGINES.weasyprint.install}`)
  return found
}

/** Per-engine options for the backend (written to <name>.<locale>.pdf.json) */
export function engineOptions(opts) {
  return {
    weasyprint: { args: ['--pdf-variant', 'pdf/ua-1'] },
    prince: { args: ['--pdf-profile=PDF/UA-1'] },
    'a11y-pdf': { args: ['render', '--allow-inaccessible', '--format', 'json'] },
    chromium: chromiumPdfOptions(opts),
  }
}

/** Options for Chromium page.pdf() (header/footer come from CSS @page: requires Chromium ≥ 131) */
export function chromiumPdfOptions(opts) {
  return {
    format: opts.size,
    landscape: opts.landscape,
    printBackground: true,
    preferCSSPageSize: true,
    // tagged PDF and bookmarks from headings (does not reach PDF/UA-1)
    tagged: true,
    outline: true,
    margin: opts.margin,
  }
}

// ── Render ─────────────────────────────────────────────────────

/**
 * Renders HTML (already rendered with data) to PDF.
 * `/static/...` paths are served from `staticDir`; other URLs (fonts, external images) load normally.
 * Returns { pdf: Buffer, engine, notes: string[] } (`notes`: what the engine reported, e.g. resources
 * that did not load).
 */
export async function renderPdf(html, opts, { staticDir, engine } = {}) {
  const id = resolveEngine(engine ?? opts.engine)
  if (sandbox && id === 'prince') throw httpErr(501, 'Prince cannot be restricted to the static directory: use WeasyPrint, a11y-pdf or Chromium in the hosted service')
  // a11y-pdf never reads the network, and the sandbox lets no engine read it: web fonts are embedded first.
  // In the sandbox the hosts come from the service configuration, never from a project's.
  let notes = []
  if (id === 'a11y-pdf' || sandbox) {
    const hosts = sandbox ? sandboxFontHosts : (opts.fontHosts ?? DEFAULT_FONT_HOSTS)
    ;({ html, notes } = await embedWebFonts(html, { hosts, fetch: fontFetch }))
  }
  if (id === 'a11y-pdf') {
    const out = await renderA11yPdf(html, { staticDir })
    return { ...out, notes: [...notes, ...out.notes], engine: id }
  }
  const pdf = id === 'chromium'
    ? await renderChromium(html, opts, { staticDir })
    : sandbox ? await renderWeasyprintSandboxed(html, { staticDir }) : await renderCli(id, html, { staticDir })
  return { pdf, engine: id, notes }
}

// fetch for web fonts (tests replace it)
let fontFetch = globalThis.fetch
export function setFontFetch(fn) { fontFetch = fn || globalThis.fetch }

// ── Sandbox (hosted service) ──────────────────────────────────
// Templates written by users must not read server files (file:///etc/…) or reach the network
// (internal hosts, cloud metadata). In sandbox mode only `data:` URLs and files of `staticDir` load.
let sandbox = false
let sandboxFontHosts = DEFAULT_FONT_HOSTS
export function setPdfSandbox(on, { fontHosts = DEFAULT_FONT_HOSTS } = {}) { sandbox = !!on; sandboxFontHosts = fontHosts }

const WEASYPRINT_SANDBOX = `
import sys, os
from urllib.parse import urlparse, unquote
import weasyprint
static = os.path.realpath(sys.argv[1]) if sys.argv[1] else None
def allowed(url):
    if url.startswith('data:'):
        return True
    u = urlparse(url)
    if u.scheme == 'file' and static:
        p = os.path.realpath(unquote(u.path))
        return p.startswith(static + os.sep) and os.path.isfile(p)
    return False
def blocked(url):
    raise ValueError('blocked by the templaitor sandbox: ' + url[:80])
try:
    from weasyprint.urls import URLFetcher  # WeasyPrint >= 67
    class Sandboxed(URLFetcher):
        def fetch(self, url, headers=None):
            return super().fetch(url, headers) if allowed(url) else blocked(url)
    fetcher = Sandboxed(allow_redirects=False)
except ImportError:
    from weasyprint import default_url_fetcher  # older versions
    def fetcher(url, *args, **kwargs):
        return default_url_fetcher(url, *args, **kwargs) if allowed(url) else blocked(url)
base = 'file://' + static + '/' if static else None
HTML = weasyprint.HTML
HTML(filename=sys.argv[2], base_url=base, url_fetcher=fetcher).write_pdf(sys.argv[3], pdf_variant='pdf/ua-1')
`

/** Python that can import weasyprint: TEMPLAITOR_PYTHON, the interpreter of the weasyprint executable (pipx, venv) or python3 */
let pythonCache = null
function sandboxPython() {
  if (process.env.TEMPLAITOR_PYTHON) return process.env.TEMPLAITOR_PYTHON
  if (pythonCache) return pythonCache
  pythonCache = 'python3'
  try {
    const bin = PDF_ENGINES.weasyprint.bin()
    const full = path.isAbsolute(bin) ? bin : (process.env.PATH || '').split(path.delimiter).map(d => path.join(d, bin)).find(f => fs.existsSync(f))
    const shebang = full && fs.readFileSync(full, 'utf8').slice(0, 300).split('\n')[0]
    const interp = shebang?.startsWith('#!') ? shebang.slice(2).trim().split(/\s+/)[0] : null
    if (interp && /python[\d.]*$/.test(interp) && fs.existsSync(interp)) pythonCache = interp
  } catch {}
  return pythonCache
}

async function renderWeasyprintSandboxed(html, { staticDir }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-pdf-'))
  try {
    const input = path.join(dir, 'document.html')
    const output = path.join(dir, 'document.pdf')
    const local = staticDir ? html.replace(/(["'(])\/static\//g, `$1${pathToFileUrl(staticDir)}/`) : html
    fs.writeFileSync(input, local)
    const python = sandboxPython()
    const { code, stderr } = await run(python, ['-I', '-c', WEASYPRINT_SANDBOX, staticDir ? fs.realpathSync(staticDir) : '', input, output], 120000)
    if (code !== 0 || !fs.existsSync(output)) {
      throw httpErr(500, `WeasyPrint failed (${code}): ${stderr.split('\n').filter(l => l.trim() && !/^WARNING/i.test(l)).slice(-3).join(' ').trim()}`)
    }
    return fs.readFileSync(output)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

async function renderCli(id, html, { staticDir }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-pdf-'))
  try {
    const input = path.join(dir, 'document.html')
    const output = path.join(dir, 'document.pdf')
    // /static/... → local files
    const local = staticDir ? html.replace(/(["'(])\/static\//g, `$1${pathToFileUrl(staticDir)}/`) : html
    fs.writeFileSync(input, local)
    const base = pathToFileUrl(staticDir || dir) + '/'
    const args = id === 'weasyprint'
      ? ['--pdf-variant', 'pdf/ua-1', '--base-url', base, input, output]
      : ['--pdf-profile=PDF/UA-1', '--baseurl', base, input, '-o', output]
    const { code, stderr } = await run(PDF_ENGINES[id].bin(), args, 120000)
    if (code !== 0 || !fs.existsSync(output)) {
      throw httpErr(500, `${PDF_ENGINES[id].label} failed (${code}): ${stderr.split('\n').filter(l => !/^WARNING/i.test(l)).slice(-5).join(' ').trim()}`)
    }
    return fs.readFileSync(output)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * a11y-pdf (https://github.com/jgermade/a11y-pdf): `a11y-pdf render` writes the PDF even when the document
 * has accessibility errors (`--allow-inaccessible`: the editor shows them, and validation reports them), and
 * prints a JSON report. It never fetches network URLs; in the hosted service `--root` keeps it inside the
 * static directory, like the WeasyPrint sandbox.
 */
async function renderA11yPdf(html, { staticDir }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-pdf-'))
  try {
    const input = path.join(dir, 'document.html')
    const output = path.join(dir, 'document.pdf')
    const local = staticDir ? html.replace(/(["'(])\/static\//g, `$1${pathToFileUrl(staticDir)}/`) : html
    fs.writeFileSync(input, local)
    const base = staticDir || dir
    const args = ['render', input, '--output', output, '--allow-inaccessible', '--format', 'json', '--base', base]
    // nothing outside the static directory (or the temporary one) loads
    if (sandbox) args.push('--root', staticDir ? fs.realpathSync(staticDir) : dir)
    const { code, stdout, stderr } = await run(PDF_ENGINES['a11y-pdf'].bin(), args, 120000)
    if ((code !== 0 && code !== 1) || !fs.existsSync(output)) {
      throw httpErr(500, `a11y-pdf failed (${code}): ${stderr.split('\n').filter(l => l.trim()).slice(-3).join(' ').trim()}`)
    }
    let report = {}
    try { report = JSON.parse(stdout) } catch {}
    return { pdf: fs.readFileSync(output), notes: a11yPdfNotes(report) }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** The report of `a11y-pdf render --format json` as messages for people */
export function a11yPdfNotes(report = {}) {
  const shorten = (u) => (u.length > 80 ? `${u.slice(0, 80)}…` : u)
  // a URL linked twice (e.g. <link> and @import of the same web font) is reported once
  return [...new Set([
    ...(report.issues || []).map(i => `a11y-pdf ${i.severity} (${i.rule}): ${i.message}`),
    ...(report.missing_glyphs ? [`a11y-pdf: characters without a glyph in any font: ${report.missing_glyphs}`] : []),
    ...(report.unloaded_stylesheets || []).map(u => `a11y-pdf: style sheet not loaded: ${shorten(u)}`),
    ...(report.unloaded_images || []).map(u => `a11y-pdf: image not loaded: ${shorten(u)}`),
    ...(report.unloaded_fonts || []).map(f => `a11y-pdf: font not loaded: ${shorten(f.url)} (${f.reason})`),
  ])]
}

// Chromium (Playwright): browser shared between requests
let browserPromise = null

function loadPlaywright() {
  for (const name of ['playwright', 'playwright-core']) {
    try { return require(name) } catch {}
  }
  throw httpErr(501, `Chromium is not available: ${PDF_ENGINES.chromium.install}`)
}

async function getBrowser() {
  if (!browserPromise) {
    const { chromium } = loadPlaywright()
    const executablePath = process.env.TEMPLAITOR_CHROMIUM || undefined
    browserPromise = chromium.launch({ executablePath, args: executablePath ? ['--no-sandbox', '--headless'] : [] })
      .catch((e) => { browserPromise = null; throw e })
    process.once('exit', () => browserPromise?.then(b => b.close()).catch(() => {}))
  }
  return browserPromise
}

export async function closePdfBrowser() {
  const b = browserPromise
  browserPromise = null
  if (b) await (await b).close().catch(() => {})
}

const BASE = 'http://templaitor.local/'

async function renderChromium(html, opts, { staticDir }) {
  const browser = await getBrowser()
  const page = await browser.newPage()
  try {
    // sandbox: everything but the static directory is blocked (data: URLs are not routed)
    if (sandbox) await page.route(url => !url.href.startsWith(BASE), route => route.abort('blockedbyclient'))
    await page.route(`${BASE}**`, async (route) => {
      const rel = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/static\//, '')
      const file = staticDir && path.resolve(staticDir, rel)
      if (file && file.startsWith(staticDir + path.sep) && fs.existsSync(file)) {
        return route.fulfill({ body: fs.readFileSync(file), contentType: mimeOf(file) })
      }
      return route.fulfill({ status: 404, body: '' })
    })
    const withBase = html.includes('<head>') ? html.replace('<head>', `<head><base href="${BASE}">`) : `<base href="${BASE}">${html}`
    await page.setContent(withBase, { waitUntil: 'networkidle', timeout: 20000 }).catch(() => {})
    await page.emulateMedia({ media: 'print' })
    return await page.pdf(chromiumPdfOptions(opts))
  } finally {
    await page.close().catch(() => {})
  }
}

// ── utilities ─────────────────────────────────────────────────

export function run(cmd, args, timeout = 60000) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let child
    try {
      child = spawn(cmd, args, { timeout })
    } catch (e) {
      return resolve({ code: -1, stdout, stderr: e.message })
    }
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    child.on('error', e => resolve({ code: -1, stdout, stderr: e.message }))
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

function pathToFileUrl(p) {
  return `file://${path.resolve(p).split(path.sep).map(encodeURIComponent).join('/')}`
}

function mimeOf(file) {
  return { '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.woff2': 'font/woff2' }[path.extname(file).toLowerCase()] || 'application/octet-stream'
}

function httpErr(status, message) {
  const err = new Error(message)
  err.status = status
  return err
}

export function pdfAvailable() {
  return ENGINE_ORDER.some(engineAvailable)
}
