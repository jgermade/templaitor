// `templaitor serve`: the hosted service (users, applications, editor per app, send API).
import http from 'node:http'
import { loadServiceConfig } from './config.js'
import { createService } from './service.js'

export async function serve({ cwd, file, port, host } = {}) {
  const config = loadServiceConfig({ cwd, file, overrides: { ...(port ? { port: Number(port) } : {}), ...(host ? { host } : {}) } })
  if (port) config.port = Number(port)
  const service = await createService(config)
  await service.sender.start()
  const cleanup = setInterval(() => service.maintenance().catch(e => console.error(e)), 3600e3)
  cleanup.unref()
  const server = http.createServer(service.handler)
  server.requestTimeout = 120000
  await new Promise(r => server.listen(config.port, config.host, r))
  console.log(`\n✎ templaitor service → ${config.baseUrl} (listening on ${config.host}:${config.port})`)
  console.log(`  data: ${config.dataDir} · database: ${config.database.driver} · storage: ${config.storage.driver} · signup: ${config.signup} · system SMTP: ${config.smtp ? config.smtp.host : 'none (codes printed here)'}\n`)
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
