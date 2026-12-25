// The `a11y-pdf` command over its WebAssembly packages (@a11y-pdf/render-wasm and @a11y-pdf/checker), so the
// engine (src/engine/pdf.js, a11y-pdf.js) runs it in the demo exactly as it runs the native binary: the same
// arguments, exit codes and JSON reports. Only what the engine uses: `--version`, `render` and `check`, with
// `--format json`. Files are read and written with `node:fs`, which in the demo is the virtual file system.
import fs from 'node:fs'

const VALUES = ['--output', '--base', '--root', '--format', '--pdf-a', '--standard']
const FLAGS = ['--allow-inaccessible', '--fillable-forms']

// The engine reads the help to know which options this version has.
const HELP = {
  render: 'Usage: a11y-pdf render [OPTIONS] --output <OUTPUT> <INPUT>\n  --allow-inaccessible --base <BASE> --root <ROOT> --pdf-a <LEVEL> --fillable-forms --format <FORMAT>\n  <link rel="attachment"> attaches files (--attach is not available here)\n',
  check: 'Usage: a11y-pdf check [OPTIONS] <INPUT>\n  --standard <STANDARD> --format <FORMAT>\n',
}

function parse(args) {
  const out = { input: null }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (VALUES.includes(a)) out[a.slice(2)] = args[++i]
    else if (FLAGS.includes(a)) out[a.slice(2)] = true
    else if (a.startsWith('-') || out.input !== null) throw new Error(`unexpected argument '${a}'`)
    else out.input = a
  }
  if (out.input === null) throw new Error('missing input file')
  return out
}

/** The file of a `file:` URL, when it is inside `dir`; null otherwise (network URLs are never loaded) */
function readInside(dir, url) {
  let file
  try {
    const u = new URL(url)
    if (u.protocol !== 'file:') return null
    file = decodeURIComponent(u.pathname)
  } catch { return null }
  return file.startsWith(`${dir}/`) && fs.existsSync(file) && fs.statSync(file).isFile() ? new Uint8Array(fs.readFileSync(file)) : null
}

/** The report of the package's `render` as `a11y-pdf render --format json` writes it */
function renderReport(r, pdf, written) {
  return {
    written,
    pdf_ua: r.pdfUa,
    pdf_a: r.pdfA,
    pages: r.pages,
    bytes: pdf.length,
    issues: r.accessibility,
    archival_issues: r.archivalIssues,
    missing_glyphs: r.missingGlyphs,
    lost_text: r.lostText,
    unloaded_stylesheets: r.unloadedStylesheets,
    unloaded_images: r.unloadedImages,
    fields: r.fields,
    unfillable: r.unfillable,
    unloaded_attachments: r.unloadedAttachments,
    unloaded_fonts: r.unloadedFonts,
    script_errors: r.scriptErrors,
  }
}

/**
 * `backend`: { version, render(html, options), check(pdf, options) }, as in the packages.
 * Returns { sync(args), run(args) }: `sync` answers what needs no module (--version, --help), or null.
 */
export function createCli(backend) {
  const ok = (stdout) => ({ code: 0, stdout, stderr: '' })

  function sync(args) {
    if (args[0] === '--version') return ok(`a11y-pdf ${backend.version}\n`)
    if (args[1] === '--help' && HELP[args[0]]) return ok(HELP[args[0]])
    return null
  }

  async function render(o) {
    const dir = (o.base ?? o.input.slice(0, o.input.lastIndexOf('/'))).replace(/\/+$/, '')
    const { pdf, report } = await backend.render(fs.readFileSync(o.input, 'utf8'), {
      baseUrl: `file://${dir.split('/').map(encodeURIComponent).join('/')}/`,
      fetch: async (url) => readInside(o.root ?? dir, url),
      ...(o['pdf-a'] ? { pdfA: o['pdf-a'] } : {}),
      ...(o['fillable-forms'] ? { fillableForms: true } : {}),
    })
    const archival = !o['pdf-a'] || report.pdfA === o['pdf-a']
    const written = archival && (report.pdfUa || !!o['allow-inaccessible'])
    if (written) fs.writeFileSync(o.output, pdf)
    return { code: report.pdfUa && archival ? 0 : 1, stdout: JSON.stringify(renderReport(report, pdf, written)), stderr: '' }
  }

  async function check(o) {
    const { passed, ...report } = await backend.check(new Uint8Array(fs.readFileSync(o.input)), { standard: o.standard ?? 'auto' })
    return { code: passed ? 0 : 1, stdout: JSON.stringify(report), stderr: '' }
  }

  async function run([command, ...args]) {
    try {
      const known = sync([command, ...args])
      if (known) return known
      const commands = { render, check }
      if (!Object.hasOwn(commands, command)) throw new Error(`unrecognized subcommand '${command}'`)
      return await commands[command](parse(args))
    } catch (err) {
      return { code: 2, stdout: '', stderr: `a11y-pdf: ${err.message}\n` }
    }
  }

  return { sync, run }
}
