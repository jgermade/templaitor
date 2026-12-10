// Hosted service: HTTP app (auth, applications, app-scoped editor API, send API, editor SPA).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase } from './db/index.js'
import { createRepo, ROLES, roleAtLeast, normEmail } from './repo.js'
import { createAuth } from './auth.js'
import { createMailer } from './mailer.js'
import { createStorage } from './storage.js'
import { createWorkspaces } from './workspaces.js'
import { createSender, messageView } from './sender.js'
import { encrypt, hashToken, randomToken, safeEqual } from './crypto.js'
import { httpError, readJson, sendJson } from './http.js'
import { listTemplates } from '../engine/project.js'
import { listVersions } from '../engine/versions.js'
import { templateSchema } from '../engine/message.js'
import { setPdfSandbox } from '../engine/pdf.js'
import { createSetup, storedSmtp } from './setup.js'
import { setupPage } from './setup-page.js'

const EDITOR_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/editor')
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
}
// editor API calls that only read or render (allowed on read-only project applications)
const READ_POSTS = new Set(['/api/preview', '/api/pdf', '/api/pdf/validate', '/api/attachment'])
/** Who may create applications (instance setting `appCreation`) */
const APP_CREATION = ['owner', 'anyone']

export async function createService(config, { transportFactory, mailTransportFactory, log = console.log, editorDist = EDITOR_DIST } = {}) {
  setPdfSandbox(true, { fontHosts: config.pdf?.fontHosts })
  const db = await openDatabase(config.database)
  const repo = createRepo(db)
  // system SMTP: the configured one, or else the one stored at setup
  const systemSmtp = async () => config.smtp ?? storedSmtp(config.secret, await repo.setting('smtp'))
  const mailer = createMailer(config, { transportFactory: mailTransportFactory, log, systemSmtp })
  const auth = createAuth({ config, repo, mailer })
  const setup = createSetup({ config, repo, mailer, auth, log })
  const storage = createStorage({ config, repo, log })
  const workspaces = createWorkspaces({ config, repo, storage })
  const sender = createSender({ config, repo, workspaces, transportFactory, log })
  const origin = new URL(config.baseUrl).origin

  // project mode: the application "project" maps the deployed folder; the configured admins administer it
  if (config.project) {
    if (!fs.existsSync(path.join(config.project.dir, 'templaitor.config.yml'))) throw new Error(`No templaitor project in ${config.project.dir} (TEMPLAITOR_PROJECT)`)
    let app = await repo.appBySlug(config.project.slug)
    if (!app) {
      const { loadProject } = await import('../engine/project.js')
      app = await repo.createApp({ name: loadProject(config.project.dir).name, slug: config.project.slug })
    }
    for (const email of config.project.admins) {
      const user = await repo.userByEmail(email) ?? await repo.createUser(email)
      if (!await repo.membership(app.id, user.id)) await repo.addMember(app.id, user.id, 'admin')
      else await repo.setRole(app.id, user.id, 'admin')
    }
  }

  // an instance with no owner starts in setup mode (or gets the configured owner)
  const setupToken = await setup.init()

  // ── helpers ──
  const requireUser = (ctx) => {
    if (!ctx.auth) throw httpError(401, 'Sign in first')
    return ctx.auth.user
  }
  const isOwner = (user) => Number(user?.is_owner) === 1
  const requireOwner = (ctx) => {
    const user = requireUser(ctx)
    if (!isOwner(user)) throw httpError(403, 'Only the owner of this templaitor can do this')
    return user
  }
  /** Role of a user in an application: their membership's, or admin for the instance owner */
  const roleIn = async (app, user) => isOwner(user) ? 'admin' : (await repo.membership(app.id, user.id))?.role ?? null
  const appFor = async (ctx, id, minRole = 'member') => {
    const user = requireUser(ctx)
    const app = await repo.appById(id)
    const role = app && await roleIn(app, user)
    if (!role) throw httpError(404, 'Application not found')
    if (!roleAtLeast(role, minRole)) throw httpError(403, `This action needs the ${minRole} role`)
    return { app, role, user }
  }
  /** Who may create applications: the owner (default) or any signed-in user */
  const appCreation = async () => {
    const value = await repo.setting('appCreation')
    return APP_CREATION.includes(value) ? value : 'owner'
  }
  const canCreateApps = async (user) => !config.project && (isOwner(user) || await appCreation() === 'anyone')
  const instanceView = async () => {
    const owner = await repo.owner()
    return {
      owner: owner ? { id: owner.id, email: owner.email, name: owner.name } : null,
      appCreation: await appCreation(),
      apps: (await repo.allApps()).map(a => ({ id: a.id, slug: a.slug, name: a.name, members: a.members, created_at: a.created_at })),
    }
  }
  const isProjectApp = (app) => !!config.project && app?.slug === config.project.slug
  const appView = (app, role) => ({
    id: app.id, slug: app.slug, name: app.name, role,
    storage: storage.driver, mapped: storage.isMapped(app),
    // project mode: the templates come from the deployed repository, so the editor is read-only
    ...(isProjectApp(app) ? { project: true, readOnly: true } : {}),
  })
  const smtpView = (app) => {
    const s = app.smtp || {}
    return { host: s.host || '', port: s.port || 587, secure: !!s.secure, user: s.user || '', from: s.from || '', hasPassword: !!s.passEnc }
  }

  async function apiKeyApp(req) {
    // project mode: keys from the deployment's configuration (TEMPLAITOR_API_KEYS)
    const bearer = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/)?.[1]
    if (bearer && config.project?.apiKeys.some(k => safeEqual(k, bearer))) {
      return { app: await repo.appBySlug(config.project.slug), key: { id: null } }
    }
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(tpl_([A-Za-z0-9]{8})_[A-Za-z0-9_-]+)$/)
    if (!m) throw httpError(401, 'Missing API key (Authorization: Bearer tpl_…)')
    const key = await repo.apiKeyByPrefix(m[2])
    if (!key || key.key_hash !== hashToken(config.secret, m[1])) throw httpError(401, 'Invalid API key')
    if (!key.last_used_at || Date.now() - key.last_used_at > 60e3) await repo.touchApiKey(key.id)
    return { app: await repo.appById(key.app_id), key }
  }

  // ── JSON routes ──
  const routes = [
    ['GET', '/healthz', async () => ({ ok: true, ...(await setup.needsSetup() ? { setup: true } : {}) })],

    // setup mode (no owner yet)
    ['GET', '/setup/status', async () => setup.status()],
    ['POST', '/setup/start', async (ctx) => setup.start(ctx.req, ctx.body)],
    ['POST', '/setup/verify', async (ctx) => setup.verify(ctx.req, ctx.res, ctx.body)],

    // session and account
    ['GET', '/auth/session', async (ctx) => {
      if (!ctx.auth) return { mode: 'service', user: null, signup: config.signup, appName: config.appName }
      const { user, session } = ctx.auth
      const apps = await repo.appsOfUser(user.id)
      const active = apps.find(o => o.id === session.active_app_id) ?? apps[0] ?? null
      return {
        mode: 'service',
        appName: config.appName,
        user: { id: user.id, email: user.email, name: user.name, passkeys: (await repo.passkeysOf(user.id)).length, owner: isOwner(user) },
        canCreateApps: await canCreateApps(user),
        apps: apps.map(o => appView(o, o.role)),
        activeApp: active ? appView(active, active.role) : null,
      }
    }],
    ['POST', '/auth/code', async (ctx) => auth.requestCode(ctx.req, ctx.body)],
    ['POST', '/auth/code/verify', async (ctx) => auth.verifyCode(ctx.req, ctx.res, ctx.body)],
    ['POST', '/auth/logout', async (ctx) => auth.logout(ctx.req, ctx.res)],
    ['POST', '/auth/passkeys/login/options', async (ctx) => auth.passkeyLoginOptions(ctx.req, ctx.res)],
    ['POST', '/auth/passkeys/login', async (ctx) => auth.passkeyLoginVerify(ctx.req, ctx.res, ctx.body)],
    ['GET', '/auth/passkeys', async (ctx) => auth.passkeys(requireUser(ctx))],
    ['POST', '/auth/passkeys/register/options', async (ctx) => auth.passkeyRegisterOptions(requireUser(ctx))],
    ['POST', '/auth/passkeys/register', async (ctx) => auth.passkeyRegisterVerify(requireUser(ctx), ctx.body)],
    ['PATCH', '/auth/passkeys/:id', async (ctx) => { await repo.renamePasskey(requireUser(ctx).id, ctx.params.id, String(ctx.body.name || '').slice(0, 60)); return { ok: true } }],
    ['DELETE', '/auth/passkeys/:id', async (ctx) => { await repo.deletePasskey(requireUser(ctx).id, ctx.params.id); return { ok: true } }],
    ['PATCH', '/auth/me', async (ctx) => { await repo.updateUser(requireUser(ctx).id, { name: String(ctx.body.name || '').trim().slice(0, 80) }); return { ok: true } }],

    // the instance (owner only): settings and ownership
    ['GET', '/instance', async (ctx) => { requireOwner(ctx); return instanceView() }],
    ['PATCH', '/instance', async (ctx) => {
      requireOwner(ctx)
      if (ctx.body.appCreation !== undefined) {
        if (!APP_CREATION.includes(ctx.body.appCreation)) throw httpError(400, `appCreation is one of ${APP_CREATION.join(', ')}`)
        await repo.setSetting('appCreation', ctx.body.appCreation)
      }
      return instanceView()
    }],
    ['POST', '/instance/owner', async (ctx) => {
      const owner = requireOwner(ctx)
      const email = normEmail(ctx.body.email)
      const target = email && await repo.userByEmail(email)
      // only someone who already has an account: a typo must not hand the instance over to a stranger
      if (!target) throw httpError(404, `${email || 'That email'} has no account here: they have to sign in once first`)
      if (target.id === owner.id) throw httpError(409, 'You are already the owner')
      await repo.setOwner(target.id)
      log?.(`templaitor owner: ${target.email} (transferred by ${owner.email})`)
      return instanceView()
    }],

    // applications
    ['GET', '/apps', async (ctx) => (await repo.appsOfUser(requireUser(ctx).id)).map(o => appView(o, o.role))],
    ['POST', '/apps', async (ctx) => {
      const user = requireUser(ctx)
      if (config.project) throw httpError(403, 'This deployment serves one project: applications cannot be created')
      if (!await canCreateApps(user)) throw httpError(403, 'Only the owner of this templaitor can create applications')
      const name = String(ctx.body.name || '').trim().slice(0, 80)
      if (!name) throw httpError(400, 'The application needs a name')
      const slug = await uniqueSlug(repo, ctx.body.slug || name)
      const app = await repo.createApp({ name, slug, adminId: user.id })
      try {
        await storage.scaffold(app, { starter: ctx.body.starter === 'demo' ? 'demo' : 'blank' })
      } catch (e) {
        await repo.deleteApp(app.id)
        throw httpError(500, `Could not create the project: ${e.message}`)
      }
      await repo.setActiveApp(ctx.auth.session.id, app.id)
      return appView(app, 'admin')
    }],
    ['POST', '/apps/:id/activate', async (ctx) => {
      const { app, role } = await appFor(ctx, ctx.params.id)
      await repo.setActiveApp(ctx.auth.session.id, app.id)
      return appView(app, role)
    }],
    ['GET', '/apps/:id', async (ctx) => {
      const { app, role } = await appFor(ctx, ctx.params.id)
      return { ...appView(app, role), smtp: roleAtLeast(role, 'admin') ? smtpView(app) : undefined }
    }],
    ['PATCH', '/apps/:id', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      const name = String(ctx.body.name || '').trim().slice(0, 80)
      if (!name) throw httpError(400, 'The application needs a name')
      await repo.renameApp(app.id, name)
      return { ok: true }
    }],
    ['DELETE', '/apps/:id', async (ctx) => {
      // the owner deletes applications; so do their admins when anyone may create them (self-service)
      const { app, user } = await appFor(ctx, ctx.params.id, 'admin')
      if (!isOwner(user) && await appCreation() !== 'anyone') throw httpError(403, 'Only the owner of this templaitor can delete applications')
      if (ctx.body.confirm !== app.slug) throw httpError(400, `Confirm with the application slug (${app.slug})`)
      await repo.deleteApp(app.id)
      storage.remove(app)
      workspaces.invalidate(app.id)
      return { ok: true }
    }],

    // members and invitations
    ['GET', '/apps/:id/members', async (ctx) => {
      const { app, role } = await appFor(ctx, ctx.params.id)
      return { members: await repo.members(app.id), invitations: roleAtLeast(role, 'admin') ? await repo.invitations(app.id) : [] }
    }],
    ['POST', '/apps/:id/invitations', async (ctx) => {
      const { app, user } = await appFor(ctx, ctx.params.id, 'admin')
      const email = normEmail(ctx.body.email)
      const newRole = checkRole(ctx.body.role || 'member')
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Enter a valid email address')
      const existing = await repo.userByEmail(email)
      if (existing && await repo.membership(app.id, existing.id)) throw httpError(409, `${email} is already a member`)
      const inv = await repo.invite({ appId: app.id, email, role: newRole, invitedBy: user.id })
      await mailer.sendInvitation(email, { applicationName: app.name, inviter: user.name || user.email }).catch(e => log?.(`invitation email: ${e.message}`))
      return inv
    }],
    ['DELETE', '/apps/:id/invitations/:iid', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      await repo.deleteInvitation(app.id, ctx.params.iid)
      return { ok: true }
    }],
    ['PATCH', '/apps/:id/members/:uid', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      const target = await repo.membership(app.id, ctx.params.uid)
      if (!target) throw httpError(404, 'Member not found')
      await repo.setRole(app.id, target.user_id, checkRole(ctx.body.role))
      return { ok: true }
    }],
    ['DELETE', '/apps/:id/members/:uid', async (ctx) => {
      const self = ctx.params.uid === requireUser(ctx).id
      const { app } = await appFor(ctx, ctx.params.id, self ? 'member' : 'admin')
      const target = await repo.membership(app.id, ctx.params.uid)
      if (!target) throw httpError(404, 'Member not found')
      await repo.removeMember(app.id, target.user_id)
      return { ok: true }
    }],

    // SMTP of the application
    ['GET', '/apps/:id/smtp', async (ctx) => smtpView((await appFor(ctx, ctx.params.id, 'admin')).app)],
    ['PUT', '/apps/:id/smtp', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      const b = ctx.body
      const host = String(b.host || '').trim()
      if (host && !/^[a-z0-9.-]+$/i.test(host)) throw httpError(400, 'Invalid SMTP host')
      const port = Number(b.port || 587)
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw httpError(400, 'Invalid SMTP port')
      const passEnc = b.password === undefined || b.password === null ? app.smtp?.passEnc || '' : encrypt(config.secret, b.password)
      await repo.setAppSmtp(app.id, host ? { host, port, secure: !!b.secure, user: String(b.user || ''), passEnc, from: String(b.from || '').trim() } : {})
      workspaces.invalidate(app.id)
      return smtpView(await repo.appById(app.id))
    }],
    ['POST', '/apps/:id/smtp/test', async (ctx) => {
      const { app, user } = await appFor(ctx, ctx.params.id, 'admin')
      const { message } = await sender.enqueue(app, {
        to: ctx.body.to || user.email,
        subject: `SMTP test · ${app.name}`,
        html: `<!doctype html><html lang="en"><head><title>SMTP test</title></head><body><p>The SMTP of <b>${escapeHtml(app.name)}</b> works.</p></body></html>`,
      }, { userId: user.id })
      return messageView(message)
    }],

    // API keys
    ['GET', '/apps/:id/keys', async (ctx) => await repo.apiKeys((await appFor(ctx, ctx.params.id, 'admin')).app.id)],
    ['POST', '/apps/:id/keys', async (ctx) => {
      const { app, user } = await appFor(ctx, ctx.params.id, 'admin')
      const prefix = randomToken(12).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).padEnd(8, '0')
      const key = `tpl_${prefix}_${randomToken(24)}`
      const row = await repo.createApiKey({ appId: app.id, name: String(ctx.body.name || 'API key').slice(0, 60), prefix, keyHash: hashToken(config.secret, key), createdBy: user.id })
      return { ...row, key } // shown once
    }],
    ['DELETE', '/apps/:id/keys/:kid', async (ctx) => {
      await repo.revokeApiKey((await appFor(ctx, ctx.params.id, 'admin')).app.id, ctx.params.kid)
      return { ok: true }
    }],

    // send log
    ['GET', '/apps/:id/messages', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id)
      return (await repo.messages(app.id, { limit: ctx.query.get('limit'), before: Number(ctx.query.get('before')) || null, status: ctx.query.get('status') || null })).map(messageView)
    }],
    ['GET', '/apps/:id/messages/:mid', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id)
      const m = await repo.message(app.id, ctx.params.mid)
      if (!m) throw httpError(404, 'Message not found')
      return { ...messageView(m), html: m.payload.html, text: m.payload.text }
    }],

    // send API (API keys)
    ['POST', '/v1/send', async (ctx) => {
      const { app, key } = await apiKeyApp(ctx.req)
      const { message, replayed, warnings } = await sender.enqueue(app, ctx.body, { apiKeyId: key.id, idempotencyKey: ctx.req.headers['idempotency-key'] })
      ctx.status = replayed ? 200 : 202
      return { ...messageView(message), warnings: warnings?.length ? warnings : undefined }
    }],
    ['POST', '/v1/render', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req)
      const b = await sender.build(app, { to: 'render@example.com', ...ctx.body })
      return { subject: b.subject, html: b.html, text: b.text, locale: b.locale, version: b.version, attachments: b.attachments?.names ?? b.attachments?.list?.map(a => a.filename) ?? [], warnings: b.warnings }
    }],
    ['GET', '/v1/messages/:mid', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req)
      const m = await repo.message(app.id, ctx.params.mid)
      if (!m) throw httpError(404, 'Message not found')
      return messageView(m)
    }],
    // versions of a hosted template (to pick one for /v1/send { version })
    ['GET', '/v1/versions', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req)
      const ws = await workspaces.get(app.id)
      const r = await listVersions(ws.project, ctx.query.get('template'), 'template', { limit: ctx.query.get('limit') })
      return { available: r.available, versions: r.versions.map(v => ({ number: v.number, rev: v.rev, short: v.short, message: v.message, author: v.author, date: v.date })) }
    }],
    // data contract of a hosted template as JSON Schema (what /v1/send expects in `data`)
    ['GET', '/v1/schema', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req)
      const ws = await workspaces.get(app.id)
      const schema = await templateSchema(ws.project, ctx.query.get('template'), { version: ctx.query.get('version') || undefined })
      if (!schema) throw httpError(404, `${ctx.query.get('template')} declares no data contract (data: in its frontmatter)`)
      return schema
    }],
    ['GET', '/v1/templates', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req)
      const ws = await workspaces.get(app.id)
      return listTemplates(ws.project).map(t => ({ id: t.id, format: t.format, langs: t.langs }))
    }],
  ].map(([method, pattern, fn]) => ({ method, fn, ...compile(pattern) }))

  // ── request handler ──
  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost')
    if (config.trustProxy) req.clientIp = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || undefined
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('X-Frame-Options', 'SAMEORIGIN')
    try {
      // `/orgs/*`: the paths before organizations were renamed applications (deprecated aliases of `/apps/*`)
      if (/^\/orgs(\/|$)/.test(url.pathname)) {
        url.pathname = `/apps${url.pathname.slice(5)}`
        res.setHeader('Deprecation', 'true')
        res.setHeader('Link', `<${url.pathname}>; rel="successor-version"`)
      }
      const isApiV1 = url.pathname.startsWith('/v1/')
      // cookie-authenticated writes must come from our own origin (CSRF)
      if (!isApiV1 && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const o = req.headers.origin
        if (o ? o !== origin : req.headers['sec-fetch-site'] === 'cross-site') throw httpError(403, 'Cross-site request blocked')
      }

      // setup mode: only the setup page, its routes, /healthz and the send API (existing API keys keep
      // sending while an upgraded installation is being claimed) answer
      const inSetup = await setup.needsSetup()
      if (url.pathname === '/setup' || url.pathname === '/setup/') {
        if (req.method !== 'GET') throw httpError(404, 'Route not found')
        if (!inSetup) return redirect(res, '/')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        return res.end(setupPage({ appName: config.appName }))
      }
      if (inSetup && !isApiV1 && url.pathname !== '/healthz' && !url.pathname.startsWith('/setup/')) {
        const json = /^\/(api|auth|apps|static|preview)(\/|$)/.test(url.pathname) || req.method !== 'GET'
        if (!json) return redirect(res, '/setup/')
        return sendJson(res, { error: 'This templaitor is not set up yet: open /setup/ to claim it', setup: true }, 503)
      }

      const ctx = { req, res, query: url.searchParams, auth: isApiV1 ? null : await auth.sessionOf(req), status: 200 }

      // app-scoped editor API, static files and shareable previews of the active app
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/static/') || url.pathname.startsWith('/preview/')) return await editorRequest(ctx, url)

      for (const r of routes) {
        if (r.method !== req.method) continue
        const m = url.pathname.match(r.re)
        if (!m) continue
        ctx.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]))
        ctx.body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await readJson(req, isApiV1 ? 40 * 1024 * 1024 : 2 * 1024 * 1024) : {}
        const out = await r.fn(ctx)
        if (!res.headersSent) sendJson(res, out, ctx.status)
        return
      }
      if (req.method === 'GET' && !isApiV1 && !url.pathname.startsWith('/auth/') && !url.pathname.startsWith('/apps')) return serveEditor(res, url.pathname, editorDist)
      throw httpError(404, 'Route not found')
    } catch (err) {
      if (!err.status) log?.(err)
      if (!res.headersSent) sendJson(res, { error: err.status ? err.message : 'Internal error', ...(err.status && err.details ? { details: err.details } : {}) }, err.status || 500)
      else res.end()
    }
  }

  async function editorRequest(ctx, url) {
    const user = requireUser(ctx)
    const appId = ctx.auth.session.active_app_id
    const app = appId && await repo.appById(appId)
    if (!app || !await roleIn(app, user)) throw httpError(409, 'Choose or create an application first')
    const write = !['GET', 'HEAD'].includes(ctx.req.method)
    const ws = await workspaces.get(appId)
    if (write && isProjectApp(ws.app) && !READ_POSTS.has(url.pathname)) {
      throw httpError(403, 'The templates of this deployment come from its repository: change them there and deploy again')
    }
    if (write && storage.driver === 'db' && !READ_POSTS.has(url.pathname)) {
      // db storage: the changes reach the database before the response is sent (read-your-writes,
      // also from other instances)
      const res = ctx.res
      const end = res.end.bind(res)
      res.end = (...args) => {
        const finish = () => end(...args)
        if (res.statusCode >= 400) return finish()
        // (on error the headers are already written: the change stays in the cache and the next sync,
        // which compares every file, stores it)
        storage.sync(ws.app).then(finish, (err) => { log?.(`db storage sync (${ws.app.slug}): ${err.message}`); finish() })
        return res
      }
    }
    ctx.req.templaitorActor = { name: user.name || user.email.split('@')[0], email: user.email } // author of saved versions
    await ws.handler(ctx.req, ctx.res)
  }

  return {
    handler,
    /** Setup token issued on start (no owner yet) or null: `templaitor serve` prints it */
    setupToken,
    setup,
    systemSmtp,
    repo,
    mailer,
    sender,
    storage,
    workspaces,
    /** Hourly housekeeping: expired sessions/codes/challenges and the send-log retention */
    async maintenance() {
      await repo.deleteExpired()
      const purged = config.send.retentionDays > 0 ? await repo.purgePayloads(Date.now() - config.send.retentionDays * 86400e3) : 0
      return { purged }
    },
    async close() {
      await sender.stop()
      await db.close()
    },
  }
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' })
  res.end()
}

function compile(pattern) {
  const keys = []
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)' })}$`)
  return { re, keys }
}

function checkRole(role) {
  if (!ROLES.includes(role)) throw httpError(400, `Unknown role ${role} (${ROLES.join(', ')})`)
  return role
}

async function uniqueSlug(repo, text) {
  const base = String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app'
  let slug = base
  for (let i = 2; await repo.appBySlug(slug); i++) slug = `${base}-${i}`
  return slug
}

function serveEditor(res, pathname, root) {
  let file = path.resolve(root, `.${decodeURIComponent(pathname)}`)
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html')
  if (!fs.existsSync(file)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
    return res.end('The editor is not built: run `npm run build`')
  }
  const immutable = /\/assets\//.test(file)
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' })
  fs.createReadStream(file).pipe(res)
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
