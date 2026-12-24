// In-browser demo of the editor (GitHub Pages /demo/): the editor plus the real engine bundled for the
// browser, with Node built-ins replaced by shims (editor/demo/shims) and a virtual fs kept in IndexedDB.
//   npm run build:demo   → dist/demo
import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (p) => fileURLToPath(new URL(p, import.meta.url))
const shim = at('./editor/demo/shims/node.js')

// a11y-pdf as WebAssembly (scripts/a11y-pdf-wasm.sh): the demo renders and validates its PDFs with it
const hasA11yPdf = fs.existsSync(at('./vendor/a11y-pdf/version.js'))
if (!hasA11yPdf) {
  const message = 'vendor/a11y-pdf is missing (scripts/a11y-pdf-wasm.sh)'
  if (process.env.CI) throw new Error(message)
  console.warn(`! ${message}: this demo cannot render PDFs`)
}
// the licenses of what is distributed with the page
const a11yPdfLicenses = {
  name: 'a11y-pdf-licenses',
  generateBundle() {
    for (const f of ['LICENSE', 'NOTICE.md']) this.emitFile({ type: 'asset', fileName: `a11y-pdf/${f}`, source: fs.readFileSync(at(`./vendor/a11y-pdf/${f}`)) })
  },
}
const a11yPdf = (file) => at(hasA11yPdf ? `./vendor/a11y-pdf/${file}` : './editor/demo/a11y-pdf/missing.js')

export default defineConfig({
  root: at('./editor/demo'),
  base: './',
  plugins: [svelte(), hasA11yPdf && a11yPdfLicenses],
  resolve: {
    alias: [
      { find: '@shared', replacement: at('./src/shared') },
      { find: '@engine', replacement: at('./src/engine') },
      { find: '@flags', replacement: at('./node_modules/country-flag-icons/3x2') },
      { find: /^(node:)?fs$/, replacement: at('./editor/demo/shims/fs.js') },
      { find: /^(node:)?path$/, replacement: 'path-browserify' },
      { find: /^(node:)?(os|module|url|http)$/, replacement: shim },
      { find: /^(node:)?child_process$/, replacement: at('./editor/demo/shims/child_process.js') },
      { find: '@a11y-pdf/render-wasm', replacement: a11yPdf('render-wasm/index.js') },
      { find: '@a11y-pdf/checker', replacement: a11yPdf('checker/index.js') },
      { find: '@a11y-pdf/version', replacement: a11yPdf('version.js') },
      // MJML's browser build (same version as `mjml`) and nunjucks' browser build
      { find: /^mjml$/, replacement: 'mjml-browser' },
      { find: /^nunjucks$/, replacement: 'nunjucks/browser/nunjucks.js' },
      // never loaded (the demo has no SMTP), kept out of the bundle
      { find: /^nodemailer$/, replacement: shim },
    ],
  },
  define: {
    // mjml-browser and friends read process.env.NODE_ENV
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  worker: { format: 'es' },
  server: { port: 5181, fs: { allow: [at('.')] } },
  build: {
    outDir: at('./dist/demo'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
  },
})
