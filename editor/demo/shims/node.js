// Stubs of the Node built-ins the engine imports but the in-browser demo never needs at run time
// (temporary directories, the HTTP server…). Programs: see child_process.js.
const unavailable = (what) => () => { throw Object.assign(new Error(`${what} is not available in the browser demo`), { code: 'ENOENT' }) }

// os
export const tmpdir = () => '/tmp'
export const homedir = () => '/'
export const platform = () => 'browser'
export const EOL = '\n'

// module
export const createRequire = () => Object.assign(unavailable('require()'), { resolve: unavailable('require.resolve()') })

// url
export const fileURLToPath = (u) => decodeURIComponent(new URL(String(u)).pathname)
export const pathToFileURL = (p) => new URL(`file://${p}`)

// http
export const createServer = unavailable('An HTTP server')

export default { tmpdir, homedir, platform, EOL, createRequire, fileURLToPath, pathToFileURL, createServer }
