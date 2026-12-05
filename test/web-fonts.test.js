import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { embedWebFonts, fontHosts, resetWebFontCache, DEFAULT_FONT_HOSTS } from '../src/engine/web-fonts.js'

const TTF = Buffer.from([0, 1, 0, 0, 9, 9, 9, 9])
const CSS = "@font-face { font-family: 'Inter'; font-weight: 400; src: url(https://fonts.gstatic.com/s/inter/a.ttf) format('truetype'); }\n" +
  "@font-face { font-family: 'Inter'; font-weight: 600; src: url(https://elsewhere.example/b.ttf) format('truetype'); }"
const SHEET = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap'

/** fetch stand-in: a map of URL → [status, body, headers]; records the requests */
function fakeFetch(routes) {
  const calls = []
  const fn = async (url, init) => {
    calls.push({ url, init })
    const [status, body = '', headers = {}] = routes[url] || [404]
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n) => headers[n.toLowerCase()] ?? null },
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
    }
  }
  fn.calls = calls
  return fn
}

const page = (head) => `<!doctype html><html><head>${head}</head><body><p>x</p></body></html>`

test('web fonts: fontHosts reads lists, strings and off switches', () => {
  assert.deepEqual(fontHosts(undefined), DEFAULT_FONT_HOSTS)
  assert.deepEqual(fontHosts(true), DEFAULT_FONT_HOSTS)
  assert.deepEqual(fontHosts(false), [])
  assert.deepEqual(fontHosts('none'), [])
  assert.deepEqual(fontHosts([]), [])
  assert.deepEqual(fontHosts(' Fonts.Example.com, cdn.example.com '), ['fonts.example.com', 'cdn.example.com'])
  assert.deepEqual(fontHosts(['a.example']), ['a.example'])
})

test('web fonts: linked and imported style sheets of allowed hosts are embedded once, with their fonts', async () => {
  resetWebFontCache()
  const fetch = fakeFetch({
    [SHEET]: [200, CSS, { 'content-type': 'text/css' }],
    'https://fonts.gstatic.com/s/inter/a.ttf': [200, TTF, { 'content-type': 'font/ttf' }],
  })
  const html = page(
    `<link href="${SHEET.replace(/&/g, '&amp;')}" rel="stylesheet" type="text/css">` +
    `<link href="https://cdn.example/other.css" rel="stylesheet">` +
    `<style type="text/css">@import url(${SHEET});</style>` +
    `<link rel="icon" href="https://fonts.googleapis.com/favicon.ico">`)
  const { html: out, notes } = await embedWebFonts(html, { fetch })
  assert.deepEqual(notes, [])
  // the <link> became a <style> with the font as a data: URL; the @import of the same sheet is dropped
  assert.ok(!out.includes(`href="${SHEET.replace(/&/g, '&amp;')}"`))
  assert.ok(!out.includes('@import'))
  assert.equal(out.split("font-family: 'Inter'; font-weight: 400").length, 2, 'the style sheet appears once')
  assert.ok(out.includes(`url("data:font/ttf;base64,${TTF.toString('base64')}")`))
  // fonts of other hosts, other style sheets and non-stylesheet links stay as they were
  assert.ok(out.includes('url(https://elsewhere.example/b.ttf)'))
  assert.ok(out.includes('<link href="https://cdn.example/other.css" rel="stylesheet">'))
  assert.ok(out.includes('<link rel="icon" href="https://fonts.googleapis.com/favicon.ico">'))
  // no redirects, a non-browser user agent (Google Fonts then serves TrueType), nothing from other hosts
  assert.deepEqual(fetch.calls.map(c => c.url), [SHEET, 'https://fonts.gstatic.com/s/inter/a.ttf'])
  for (const c of fetch.calls) {
    assert.equal(c.init.redirect, 'manual')
    assert.equal(c.init.headers['User-Agent'], 'templaitor')
  }

  // a second document reuses the downloads
  await embedWebFonts(html, { fetch })
  assert.equal(fetch.calls.length, 2)
})

test('web fonts: only https on the listed hosts; failures leave the link and are reported', async () => {
  resetWebFontCache()
  const fetch = fakeFetch({
    'https://fonts.googleapis.com/moved.css': [302, '', { location: 'http://169.254.169.254/' }],
    'https://fonts.googleapis.com/big.css': [200, 'x', { 'content-length': String(10 * 1024 * 1024) }],
  })
  const links = [
    'http://fonts.googleapis.com/plain.css',
    'https://fonts.googleapis.com:8443/port.css',
    'https://user@fonts.googleapis.com/auth.css',
    'https://fonts.googleapis.com.evil.example/x.css',
    'https://fonts.googleapis.com/moved.css',
    'https://fonts.googleapis.com/big.css',
  ]
  const html = page(links.map(l => `<link rel="stylesheet" href="${l}">`).join(''))
  const { html: out, notes } = await embedWebFonts(html, { fetch })
  assert.equal(out, html)
  assert.deepEqual(fetch.calls.map(c => c.url), ['https://fonts.googleapis.com/moved.css', 'https://fonts.googleapis.com/big.css'])
  assert.deepEqual(notes.sort(), [
    'web font style sheet not downloaded: https://fonts.googleapis.com/big.css (too large)',
    'web font style sheet not downloaded: https://fonts.googleapis.com/moved.css (HTTP 302)',
  ])
  // no hosts: nothing is downloaded
  assert.deepEqual(await embedWebFonts(page(`<link rel="stylesheet" href="${SHEET}">`), { hosts: [], fetch }), { html: page(`<link rel="stylesheet" href="${SHEET}">`), notes: [] })
})

test('web fonts: a11y-pdf gets the fonts embedded; in the sandbox the service hosts apply, not the project\'s', async (t) => {
  const { renderPdf, resetEngineCache, setPdfSandbox, setFontFetch, pdfOptions } = await import('../src/engine/pdf.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-fake-a11y-fonts-'))
  const bin = path.join(dir, 'a11y-pdf')
  const seen = path.join(dir, 'input.html')
  // stand-in: keeps the HTML it was given, writes a PDF and an empty report
  fs.writeFileSync(bin, '#!/bin/sh\nif [ "$2" = "--help" ]; then echo "  --root <dir>"; exit 0; fi\n' +
    `cp "$2" '${seen}'\nout=""; prev=""\nfor a in "$@"; do [ "$prev" = "--output" ] && out="$a"; prev="$a"; done\n` +
    "printf '%%PDF-1.7\\n' > \"$out\"\necho '{}'\n")
  fs.chmodSync(bin, 0o755)
  const prev = process.env.TEMPLAITOR_A11Y_PDF
  process.env.TEMPLAITOR_A11Y_PDF = bin
  resetEngineCache()
  resetWebFontCache()
  const fetch = fakeFetch({
    [SHEET]: [200, CSS],
    'https://fonts.gstatic.com/s/inter/a.ttf': [200, TTF],
    'https://fonts.example.org/f.css': [200, '@font-face { font-family: F; src: url(f.ttf) }'],
  })
  setFontFetch(fetch)
  t.after(() => {
    if (prev == null) delete process.env.TEMPLAITOR_A11Y_PDF; else process.env.TEMPLAITOR_A11Y_PDF = prev
    setPdfSandbox(false)
    setFontFetch(null)
    resetEngineCache()
    resetWebFontCache()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const html = page(`<link rel="stylesheet" href="${SHEET}"><link rel="stylesheet" href="https://fonts.example.org/f.css">`)
  const opts = { ...pdfOptions({}), fontHosts: ['fonts.example.org'] }

  // the project's hosts (fonts.example.org) outside the sandbox
  await renderPdf(html, opts, { engine: 'a11y-pdf' })
  let input = fs.readFileSync(seen, 'utf8')
  assert.ok(input.includes('font-family: F'), 'the project host is embedded')
  assert.ok(input.includes(`href="${SHEET}"`), 'Google Fonts is not in this project\'s list')

  // the sandbox ignores the project's list: the service's (Google Fonts by default) applies
  setPdfSandbox(true)
  await renderPdf(html, opts, { engine: 'a11y-pdf' })
  input = fs.readFileSync(seen, 'utf8')
  assert.ok(input.includes('https://fonts.example.org/f.css'), 'a project cannot widen the sandbox')
  assert.ok(input.includes(`data:font/ttf;base64,${TTF.toString('base64')}`))

  setPdfSandbox(true, { fontHosts: [] })
  await renderPdf(html, opts, { engine: 'a11y-pdf' })
  assert.equal(fs.readFileSync(seen, 'utf8'), html, 'the service can turn the download off')
})
