// In-browser demo of the editor (GitHub Pages /demo/): the editor plus the real engine bundled for the
// browser, with Node built-ins replaced by shims (editor/demo/shims) and a virtual fs kept in IndexedDB.
//   npm run build:demo   → dist/demo
import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (p) => fileURLToPath(new URL(p, import.meta.url))
const shim = at('./editor/demo/shims/node.js')

// a11y-pdf as WebAssembly (npm packages): the demo renders and validates its PDFs with it
const a11yPdf = at('./node_modules/@a11y-pdf/render-wasm')
// the licenses of what is distributed with the page
const a11yPdfLicenses = {
  name: 'a11y-pdf-licenses',
  generateBundle() {
    for (const f of ['LICENSE', 'NOTICE.md']) this.emitFile({ type: 'asset', fileName: `a11y-pdf/${f}`, source: fs.readFileSync(`${a11yPdf}/${f}`) })
  },
}

export default defineConfig({
  root: at('./editor/demo'),
  base: './',
  plugins: [svelte(), a11yPdfLicenses],
  resolve: {
    alias: [
      { find: '@shared', replacement: at('./src/shared') },
      { find: '@engine', replacement: at('./src/engine') },
      { find: '@flags', replacement: at('./node_modules/country-flag-icons/3x2') },
      { find: /^(node:)?fs$/, replacement: at('./editor/demo/shims/fs.js') },
      { find: /^(node:)?path$/, replacement: 'path-browserify' },
      { find: /^(node:)?(os|module|url|http)$/, replacement: shim },
      { find: /^(node:)?child_process$/, replacement: at('./editor/demo/shims/child_process.js') },
      // the package does not export its package.json
      { find: '@a11y-pdf/version', replacement: `${a11yPdf}/package.json` },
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
  // they find their modules and fonts next to them
  optimizeDeps: { exclude: ['@a11y-pdf/render-wasm', '@a11y-pdf/checker'] },
  server: { port: 5181, fs: { allow: [at('.')] } },
  build: {
    outDir: at('./dist/demo'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
  },
})
