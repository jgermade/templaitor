// One templaitor project (+ editor API handler) per application, cached in memory.
import { loadProject } from '../engine/project.js'
import { createHandler } from '../server/server.js'
import { decrypt } from './crypto.js'
import { safeFetch } from './netguard.js'
import { gitVersionStore } from '../engine/history.js'
import { autoVersionStore } from '../engine/versions.js'
import { dbVersionStore } from './versions.js'

export function createWorkspaces({ config, repo, storage }) {
  const cache = new Map()
  const loading = new Map()

  /** SMTP of an app in the shape the engine expects (password decrypted) or null */
  function smtpOf(app) {
    const s = app.smtp || {}
    // project mode: the deployment's SMTP (TEMPLAITOR_SMTP_*) unless the project has its own
    if (!s.host && config.project && app.slug === config.project.slug && config.smtp?.host) {
      return { ...config.smtp, label: 'Send test', web: null }
    }
    if (!s.host) return null
    return {
      host: s.host,
      port: Number(s.port || 587),
      secure: !!s.secure,
      user: s.user || '',
      pass: s.passEnc ? decrypt(config.secret, s.passEnc) : '',
      from: s.from || `no-reply@${config.rpId}`,
      label: 'Send test',
      web: null,
    }
  }

  return {
    smtpOf,
    async get(appId) {
      if (cache.has(appId)) {
        // other instances may have changed the app (SMTP) or its files (db storage)
        const ws = cache.get(appId)
        const app = await repo.appById(appId)
        if (!app) { cache.delete(appId); return null }
        ws.app = app
        ws.project.smtp = smtpOf(app)
        if (storage.driver === 'db') await storage.projectDir(app)
        return ws
      }
      // concurrent first requests share the same load
      if (!loading.has(appId)) {
        loading.set(appId, (async () => {
          const app = await repo.appById(appId)
          if (!app) return null
          const project = loadProject(await storage.projectDir(app))
          project.smtp = smtpOf(app) // test sends use the app's SMTP, never the project file's
          project.fetchImpl = safeFetch // remote attachments: public hosts only
          // versions: database rows (db storage) or git commits in the app's own folder (fs storage; a mapped
          // folder may live inside a larger checkout, any other folder must be its own repository)
          project.versionStore = storage.driver === 'db'
            ? dbVersionStore({ repo, appId: app.id })
            : storage.isMapped(app)
              ? autoVersionStore(project, { committer: { name: config.appName, email: `templaitor@${config.rpId}` } }) // a checkout, or a snapshot without .git
              : gitVersionStore(project, { rootMustBe: project.cwd, committer: { name: config.appName, email: `templaitor@${config.rpId}` } })
          const ws = { app, project, handler: createHandler(project) }
          cache.set(appId, ws)
          return ws
        })().finally(() => loading.delete(appId)))
      }
      return loading.get(appId)
    },
    invalidate: (appId) => cache.delete(appId),
  }
}
