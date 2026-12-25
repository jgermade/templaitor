// `templaitor serve`: the hosted service (users, applications, editor per app, send API).
import http from 'node:http'
import { loadServiceConfig } from './config.js'
import { createService } from './app.js'

export async function serve({ cwd, file, port, host } = {}) {
  const config = loadServiceConfig({ cwd, file, overrides: { ...(port ? { port: Number(port) } : {}), ...(host ? { host } : {}) } })
  if (port) config.port = Number(port)
  const service = await createService(config)
  await service.sender.start()
  service.bounces.start()
  const cleanup = setInterval(() => service.maintenance().catch(e => console.error(e)), 3600e3)
  cleanup.unref()
  const server = http.createServer(service.handler)
  server.requestTimeout = 120000
  await new Promise(r => server.listen(config.port, config.host, r))
  console.log(`\n✎ templaitor service → ${config.baseUrl} (listening on ${config.host}:${config.port})`)
  if (service.setupToken) {
    console.log(`
  ┌─ Setup ─────────────────────────────────────────────────────────────
  │ This templaitor has no owner. Open ${config.baseUrl}/setup/
  │ and enter this setup token (valid for 1 hour, until the next restart):
  │
  │   ${service.setupToken}
  │
  │ (or set TEMPLAITOR_OWNER to name the owner without the setup page)
  └─────────────────────────────────────────────────────────────────────`)
  }
  console.log(`  data: ${config.dataDir} · database: ${config.database.driver} · storage: ${config.storage.driver} · signup: ${config.signup} · system SMTP: ${(await service.systemSmtp())?.host ?? (service.setupToken ? 'entered at setup' : 'none (codes printed here)')}\n`)
  if (config.project && !config.smtpApps && !await service.canSend(config.project.slug)) {
    console.log('  The project has no email service, so it cannot send: add one in Admin → Email services, or set TEMPLAITOR_SMTP_APPS=true to send with the system SMTP\n')
  }
  const stop = async () => {
    console.log('\nStopping…')
    server.close()
    await service.close()
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return { server, service, config }
}

/**
 * `templaitor owner --email …`: hands the ownership of the instance over from the server (recovery when the
 * owner's email is gone, or to claim the instance without the setup page). Needs database access, like setup.
 */
export async function setOwner({ cwd, file, email, env = process.env }) {
  const { openDatabase } = await import('./db/index.js')
  const { createRepo, normEmail } = await import('./repo.js')
  email = normEmail(email)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Usage: templaitor owner --email <address>')
  const config = loadServiceConfig({ cwd, file, env })
  const db = await openDatabase(config.database)
  try {
    const repo = createRepo(db)
    const previous = await repo.owner()
    const user = await repo.userByEmail(email) ?? await repo.createUser(email, email.split('@')[0])
    await repo.setOwner(user.id)
    return { email: user.email, previous: previous?.email ?? null }
  } finally {
    await db.close()
  }
}
