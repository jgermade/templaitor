// `node:child_process` for the in-browser demo: the only program "installed" is a11y-pdf, which runs as
// WebAssembly (../a11y-pdf). Every other one (git, weasyprint, prince, veraPDF, docker) is not found.
import { Buffer } from 'buffer'
import { createCli } from '../a11y-pdf/cli.js'
import { backend } from '../a11y-pdf/client.js'

const a11yPdf = backend && createCli(backend)
const notFound = (cmd) => Object.assign(new Error(`${cmd}: not available in the browser demo`), { code: 'ENOENT' })

export function spawnSync(cmd, args = []) {
  const r = cmd === 'a11y-pdf' ? a11yPdf?.sync(args) : null
  return r ? { status: r.code, stdout: r.stdout, stderr: r.stderr } : { status: null, error: notFound(cmd), stdout: '', stderr: '' }
}

/** Enough of a ChildProcess for `run` (src/engine/pdf.js): `data` of stdout and stderr, `close` and `error` */
export function spawn(cmd, args = []) {
  const emitter = () => {
    const on = {}
    return { on(name, fn) { (on[name] ??= []).push(fn); return this }, emit: (name, v) => on[name]?.forEach(fn => fn(v)) }
  }
  const child = { ...emitter(), stdout: emitter(), stderr: emitter() }
  const start = async () => {
    if (cmd !== 'a11y-pdf' || !a11yPdf) return child.emit('error', notFound(cmd))
    const { code, stdout, stderr } = await a11yPdf.run(args)
    if (stdout) child.stdout.emit('data', Buffer.from(stdout))
    if (stderr) child.stderr.emit('data', Buffer.from(stderr))
    child.emit('close', code)
  }
  queueMicrotask(start)
  return child
}

export const execFile = (cmd, args, opts, cb) => {
  const done = typeof opts === 'function' ? opts : cb
  queueMicrotask(() => done?.(notFound(cmd), '', ''))
}
export const exec = (cmd) => { throw notFound(cmd) }

export default { spawnSync, spawn, execFile, exec }
