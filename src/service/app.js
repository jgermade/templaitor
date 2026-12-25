// Hosted service: HTTP app (auth, applications, app-scoped editor API, send API, editor SPA).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDatabase } from './db/index.js'
import { createRepo, ROLES, roleAtLeast, normEmail } from './repo.js'
import { createAuth, signupPolicy } from './auth.js'
import { createMailer } from './mailer.js'
import { createStorage } from './storage.js'
import { createWorkspaces } from './workspaces.js'
import { bareAddress, bounceView, createBounces, enhancedStatus, parseBounce, parseBounceForm, suppressionView } from './bounces.js'
import { createSender, messageView } from './sender.js'
import { hashToken, randomToken, safeEqual } from './crypto.js'
import { httpError, readForm, readJson, sendJson } from './http.js'
import { listTemplates } from '../engine/project.js'
import { listVersions } from '../engine/versions.js'
import { templateSchema } from '../engine/message.js'
import { setPdfSandbox } from '../engine/pdf.js'
import { createMailServices, mailServiceView } from './mail-services.js'
import { createSetup, storedSmtp, parseSmtpForm, SECURITY } from './setup.js'
import { createOAuth, parseScopes, parsePublicKey, checkJwksUri } from './oauth.js'

const EDITOR_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist/editor')
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
}
// editor API calls that only read or render (allowed on read-only project applications)
const READ_POSTS = new Set(['/api/preview', '/api/pdf', '/api/pdf/validate', '/api/attachment'])
/** Who may create applications (instance setting `appCreation`) */
const APP_CREATION = ['owner', 'anyone']
/** Who may sign in (instance setting `signup`, default from the configuration) */
const SIGNUP = ['open', 'invite']
const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'bounced', 'failed']
const DAY = 86400e3

export async function createService(config, { transportFactory, mailTransportFactory, imapFactory, jwksFetch, jwksRefreshMs, log = console.log, editorDist = EDITOR_DIST } = {}) {
  setPdfSandbox(true, { fontHosts: config.pdf?.fontHosts })
  const db = await openDatabase(config.database)
  const repo = createRepo(db)
  // system SMTP: the configured one, or else the one stored at setup
  const systemSmtp = async () => config.smtp ?? storedSmtp(config.secret, await repo.setting('smtp'))
  const mailer = createMailer(config, { transportFactory: mailTransportFactory, log, systemSmtp })
  const auth = createAuth({ config, repo, mailer })
  const setup = createSetup({ config, repo, mailer, auth, log })
  const oauth = createOAuth({ config, repo, log, jwksFetch, jwksRefreshMs })
  const storage = createStorage({ config, repo, log })
  const mailServices = createMailServices({ config, repo, systemSmtp })
  const workspaces = createWorkspaces({ config, repo, storage, mailServices })
  const bounces = createBounces({ config, repo, imapFactory, log })
  const sender = createSender({ config, repo, workspaces, mailServices, bounces, transportFactory, log })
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
      signup: await signupPolicy(config, repo),
      signupDefault: config.signup,
      systemSmtpApps: await mailServices.systemAllowed(),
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
  /** Email services of an application: its own, the shared ones (without their settings) and the one it uses */
  const servicesView = async (app) => {
    const smtp = await systemSmtp()
    const allowed = await mailServices.systemAllowed()
    return {
      current: app.mail_service ?? null,
      system: { allowed: allowed && !!smtp, from: allowed && smtp ? smtp.from : null },
      services: (await mailServices.available(app)).map(s => mailServiceView(s, { full: !!s.app_id })),
    }
  }
  const sharedServicesView = async () => {
    const use = await repo.mailServiceUse()
    return (await repo.mailServices(null)).map(s => ({ ...mailServiceView(s), apps: use.get(s.id) ?? 0 }))
  }
  const serviceOf = async (appId, id) => {
    const s = await repo.mailService(id)
    if (!s || s.app_id !== appId) throw httpError(404, 'Email service not found')
    return s
  }
  /** Sends a test email with some SMTP settings (none: the system SMTP) and waits for the server's answer */
  async function testSmtp(to, { what, detail, smtp }) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw httpError(400, 'Enter a valid email address')
    try {
      await mailer.send({
        to, subject: `${what} test · ${config.appName}`, text: detail,
        html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(what)} test</title></head><body><p>${escapeHtml(detail)}</p></body></html>`,
      }, { smtp })
    } catch (e) {
      throw httpError(502, `The SMTP server refused the test: ${e.message}`)
    }
    return { ok: true, to, via: (smtp ?? await systemSmtp())?.host ?? null }
  }
  const testService = (s, to) => testSmtp(to, { what: s.name, detail: `The email service ${s.name} of ${config.baseUrl} works.`, smtp: mailServices.toSmtp(s) })
  const bouncesView = (app) => {
    const s = app.bounces
    return {
      address: s.address || '', host: s.host || '', port: s.port || 993, security: s.security || 'tls', user: s.user || '', mailbox: s.mailbox || 'INBOX', hasPassword: !!s.passEnc,
      checkedAt: app.bounceState.checkedAt ?? null, error: app.bounceState.error ?? null,
    }
  }
  const detailView = async (m) => messageView(m, (await repo.bouncesOf(m.id)).map(bounceView))
  const allowAgain = async (app, address) => {
    if (!await repo.unsuppress(app.id, bareAddress(address))) throw httpError(404, 'This address is not suppressed')
    return { ok: true }
  }
  /** The system SMTP (sign-in codes, invitations): from the configuration (read-only here) or stored at setup */
  const systemSmtpView = async () => {
    const apps = { apps: await mailServices.systemAllowed(), appsFromConfig: config.smtpApps != null }
    if (config.smtp) {
      const c = config.smtp
      return { fromConfig: true, host: c.host || '', port: c.port, security: c.secure ? 'tls' : 'starttls', user: c.user || '', from: c.from || '', hasPassword: !!c.pass, ...apps }
    }
    const s = await repo.setting('smtp')
    return { fromConfig: false, host: s?.host || '', port: s?.port || 587, security: s?.security || 'starttls', user: s?.user || '', from: s?.from || '', hasPassword: !!s?.passEnc, ...apps }
  }
  const messageOf = async (ctx, minRole = 'member') => {
    const { app, user } = await appFor(ctx, ctx.params.id, minRole)
    const m = await repo.message(app.id, ctx.params.mid)
    if (!m) throw httpError(404, 'Message not found')
    return { app, user, message: m }
  }
  /** A query parameter as a number of milliseconds (timestamps), or null */
  const msParam = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)

  /**
   * Caller of the send API: an API key (full access) or an access token of an API client (its scopes) →
   * { app, key, client }. `scope`: what the route needs (send · render · read).
   */
  async function apiKeyApp(req, scope) {
    // project mode: keys from the deployment's configuration (TEMPLAITOR_API_KEYS)
    const bearer = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/)?.[1]
    if (bearer && config.project?.apiKeys.some(k => safeEqual(k, bearer))) {
      return { app: await repo.appBySlug(config.project.slug), key: { id: null }, client: null }
    }
    // access token from POST /oauth/token (private_key_jwt clients)
    if (bearer?.startsWith('tplat_')) {
      const t = await oauth.accessToken(bearer)
      if (!t) throw httpError(401, 'Invalid or expired access token')
      if (scope && !t.scopes.includes(scope)) throw httpError(403, `This access token lacks the ${scope} scope`)
      return { app: await repo.appById(t.client.app_id), key: { id: null }, client: t.client }
    }
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(tpl_([A-Za-z0-9]{8})_[A-Za-z0-9_-]+)$/)
    if (!m) throw httpError(401, 'Missing API key or access token (Authorization: Bearer …)')
    const key = await repo.apiKeyByPrefix(m[2])
    if (!key || key.key_hash !== hashToken(config.secret, m[1])) throw httpError(401, 'Invalid API key')
    if (!key.last_used_at || Date.now() - key.last_used_at > 60e3) await repo.touchApiKey(key.id)
    return { app: await repo.appById(key.app_id), key, client: null }
  }
  const clientView = async (c) => ({
    id: c.id, name: c.name, scopes: c.scopes, jwksUri: c.jwks_uri ?? null, enabled: !c.disabled_at,
    keys: c.jwks_uri ? [] : (await repo.clientKeys(c.id)).map(k => ({ id: k.id, kid: k.kid, kty: k.jwk.kty, alg: k.jwk.alg ?? null, createdAt: k.created_at })),
    createdAt: c.created_at, lastUsedAt: c.last_used_at ?? null,
  })
  const clientOf = async (ctx) => {
    const { app, user } = await appFor(ctx, ctx.params.id, 'admin')
    const client = await repo.apiClient(ctx.params.cid)
    if (!client || client.app_id !== app.id) throw httpError(404, 'API client not found')
    return { app, user, client }
  }
  const addKeys = async (clientId, list) => {
    if (!Array.isArray(list)) throw httpError(400, 'keys is a list of PEM public keys or JWKs')
    for (const input of list.slice(0, 10)) {
      const { kid, jwk } = await parsePublicKey(input)
      if (!await repo.addClientKey(clientId, kid, jwk)) throw httpError(409, `The client already has a key with kid ${kid}`)
    }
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
      if (!ctx.auth) return { mode: 'service', user: null, signup: await signupPolicy(config, repo), appName: config.appName }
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
    ['POST', '/auth/passkeys/register', async (ctx) => auth.passkeyRegisterVerify(ctx.req, requireUser(ctx), ctx.body)],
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
      if (ctx.body.signup !== undefined) {
        if (!SIGNUP.includes(ctx.body.signup)) throw httpError(400, `signup is one of ${SIGNUP.join(', ')}`)
        await repo.setSetting('signup', ctx.body.signup)
      }
      if (ctx.body.systemSmtpApps !== undefined) {
        if (typeof ctx.body.systemSmtpApps !== 'boolean') throw httpError(400, 'systemSmtpApps is true or false')
        if (config.smtpApps != null) throw httpError(409, 'This comes from the configuration (`smtp.apps` or TEMPLAITOR_SMTP_APPS): change it there')
        await repo.setSetting('systemSmtpApps', ctx.body.systemSmtpApps)
      }
      return instanceView()
    }],
    ['GET', '/instance/users', async (ctx) => {
      requireOwner(ctx)
      return (await repo.allUsers()).map(u => ({ id: u.id, email: u.email, name: u.name, owner: u.is_owner === 1, apps: u.apps, createdAt: u.created_at, lastLoginAt: u.last_login_at ?? null }))
    }],
    ['DELETE', '/instance/users/:uid', async (ctx) => {
      const owner = requireOwner(ctx)
      const target = await repo.userById(ctx.params.uid)
      if (!target) throw httpError(404, 'User not found')
      if (target.id === owner.id) throw httpError(409, 'The owner cannot be deleted: transfer the ownership first')
      await repo.deleteUser(target.id)
      log?.(`templaitor: user ${target.email} deleted by the owner (${owner.email})`)
      return { ok: true }
    }],
    ['GET', '/instance/smtp', async (ctx) => { requireOwner(ctx); return systemSmtpView() }],
    ['PUT', '/instance/smtp', async (ctx) => {
      requireOwner(ctx)
      if (config.smtp) throw httpError(409, 'The system SMTP comes from the configuration (templaitor.server.yml or TEMPLAITOR_SMTP_*): change it there')
      const prev = await repo.setting('smtp')
      const keep = ctx.body.password === undefined || ctx.body.password === null
      const next = parseSmtpForm(config.secret, { ...ctx.body, security: SECURITY.includes(ctx.body.security) ? ctx.body.security : undefined })
      await repo.setSetting('smtp', keep && prev?.passEnc ? { ...next, passEnc: prev.passEnc } : next)
      return systemSmtpView()
    }],
    ['POST', '/instance/smtp/test', async (ctx) => {
      const owner = requireOwner(ctx)
      return testSmtp(normEmail(ctx.body.to || owner.email), {
        what: 'System SMTP', detail: `The system SMTP of ${config.baseUrl} works: sign-in codes and invitations go out through it.`,
      })
    }],
    // email services shared with every application
    ['GET', '/instance/services', async (ctx) => { requireOwner(ctx); return sharedServicesView() }],
    ['POST', '/instance/services', async (ctx) => {
      requireOwner(ctx)
      const s = await mailServices.save(null, ctx.body)
      ctx.status = 201
      return mailServiceView(s)
    }],
    ['PUT', '/instance/services/:sid', async (ctx) => {
      requireOwner(ctx)
      return mailServiceView(await mailServices.save(null, ctx.body, await serviceOf(null, ctx.params.sid)))
    }],
    ['DELETE', '/instance/services/:sid', async (ctx) => {
      requireOwner(ctx)
      await repo.deleteMailService((await serviceOf(null, ctx.params.sid)).id)
      return { ok: true }
    }],
    ['POST', '/instance/services/:sid/test', async (ctx) => {
      const owner = requireOwner(ctx)
      return testService(await serviceOf(null, ctx.params.sid), normEmail(ctx.body.to || owner.email))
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
      return { ...appView(app, role), mailService: roleAtLeast(role, 'admin') ? app.mail_service ?? null : undefined }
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

    // email services of the application: its own list, and which one it sends with
    ['GET', '/apps/:id/services', async (ctx) => servicesView((await appFor(ctx, ctx.params.id, 'admin')).app)],
    ['POST', '/apps/:id/services', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      const s = await mailServices.save(app.id, ctx.body)
      // the first one is used without further steps
      if (!app.mail_service) await repo.useMailService(app.id, s.id)
      ctx.status = 201
      return mailServiceView(s)
    }],
    ['PUT', '/apps/:id/services/:sid', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      return mailServiceView(await mailServices.save(app.id, ctx.body, await serviceOf(app.id, ctx.params.sid)))
    }],
    ['DELETE', '/apps/:id/services/:sid', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      await repo.deleteMailService((await serviceOf(app.id, ctx.params.sid)).id)
      return { ok: true }
    }],
    ['POST', '/apps/:id/services/:sid/test', async (ctx) => {
      const { app, user } = await appFor(ctx, ctx.params.id, 'admin')
      const s = (await mailServices.available(app)).find(x => x.id === ctx.params.sid)
      if (!s) throw httpError(404, 'Email service not found')
      return testService(s, normEmail(ctx.body.to || user.email))
    }],
    ['PUT', '/apps/:id/service', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      const id = ctx.body.id ?? null
      if (id === null) {
        if (!await mailServices.systemAllowed()) throw httpError(403, 'The owner of this templaitor does not allow applications to send with the system SMTP')
      } else if (!(await mailServices.available(app)).some(s => s.id === id)) throw httpError(404, 'Email service not found')
      await repo.useMailService(app.id, id)
      return servicesView(await repo.appById(app.id))
    }],

    // bounces: the mailbox they arrive at and the addresses that get no more emails
    ['GET', '/apps/:id/bounces', async (ctx) => bouncesView((await appFor(ctx, ctx.params.id, 'admin')).app)],
    ['PUT', '/apps/:id/bounces', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      await repo.setAppBounces(app.id, parseBounceForm(config.secret, ctx.body, app.bounces))
      return bouncesView(await repo.appById(app.id))
    }],
    ['POST', '/apps/:id/bounces/check', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      if (!app.bounces.host) throw httpError(409, 'This application has no bounce mailbox')
      const r = await bounces.check(app)
      return { ...r, settings: bouncesView(await repo.appById(app.id)) }
    }],
    ['GET', '/apps/:id/suppressions', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      return (await repo.suppressions(app.id, { limit: ctx.query.get('limit'), q: ctx.query.get('q') })).map(suppressionView)
    }],
    ['DELETE', '/apps/:id/suppressions/:address', async (ctx) => allowAgain((await appFor(ctx, ctx.params.id, 'admin')).app, ctx.params.address)],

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

    // API clients (private_key_jwt)
    ['GET', '/apps/:id/clients', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id, 'admin')
      return Promise.all((await repo.apiClients(app.id)).map(clientView))
    }],
    ['POST', '/apps/:id/clients', async (ctx) => {
      const { app, user } = await appFor(ctx, ctx.params.id, 'admin')
      const name = String(ctx.body.name || '').trim().slice(0, 60)
      if (!name) throw httpError(400, 'The API client needs a name')
      const jwksUri = checkJwksUri(ctx.body.jwksUri ?? null)
      const keys = ctx.body.keys ?? []
      if (!jwksUri && !keys.length) throw httpError(400, 'Give the client a public key (keys) or a jwks_uri (jwksUri)')
      if (jwksUri && keys.length) throw httpError(400, 'Either keys or a jwksUri, not both')
      const scopes = parseScopes(ctx.body.scopes)
      for (const k of keys) await parsePublicKey(k) // validate before creating anything
      const client = await repo.createApiClient({ appId: app.id, name, scopes, jwksUri, createdBy: user.id })
      await addKeys(client.id, keys)
      ctx.status = 201
      return clientView(await repo.apiClient(client.id))
    }],
    ['GET', '/apps/:id/clients/:cid', async (ctx) => clientView((await clientOf(ctx)).client)],
    ['PATCH', '/apps/:id/clients/:cid', async (ctx) => {
      const { client } = await clientOf(ctx)
      const b = ctx.body
      const patch = {}
      if (b.name !== undefined) {
        patch.name = String(b.name).trim().slice(0, 60)
        if (!patch.name) throw httpError(400, 'The API client needs a name')
      }
      if (b.scopes !== undefined) patch.scopes = parseScopes(b.scopes, { fallback: [] })
      if (b.jwksUri !== undefined) {
        patch.jwksUri = checkJwksUri(b.jwksUri)
        if (!patch.jwksUri && !(await repo.clientKeys(client.id)).length) throw httpError(400, 'Add a public key before removing the jwks_uri')
      }
      if (b.enabled !== undefined) patch.disabled = !b.enabled
      await repo.updateApiClient(client.id, patch)
      // narrower access takes effect now: the tokens already issued are revoked
      if (patch.disabled || patch.scopes || patch.jwksUri !== undefined) await repo.revokeClientTokens(client.id)
      return clientView(await repo.apiClient(client.id))
    }],
    ['DELETE', '/apps/:id/clients/:cid', async (ctx) => {
      const { app, client } = await clientOf(ctx)
      await repo.deleteApiClient(app.id, client.id)
      return { ok: true }
    }],
    ['POST', '/apps/:id/clients/:cid/keys', async (ctx) => {
      const { client } = await clientOf(ctx)
      if (client.jwks_uri) throw httpError(409, 'This client takes its keys from its jwks_uri')
      await addKeys(client.id, [ctx.body.key])
      ctx.status = 201
      return clientView(client)
    }],
    ['DELETE', '/apps/:id/clients/:cid/keys/:kid', async (ctx) => {
      const { client } = await clientOf(ctx)
      const keys = await repo.clientKeys(client.id)
      if (!keys.some(k => k.id === ctx.params.kid)) throw httpError(404, 'Key not found')
      if (keys.length === 1) throw httpError(409, 'A client needs at least one key: add the new one first')
      await repo.deleteClientKey(client.id, ctx.params.kid)
      return clientView(client)
    }],

    // OAuth 2.0 token endpoint (client credentials with private_key_jwt) and its metadata (RFC 8414)
    ['GET', '/.well-known/oauth-authorization-server', async () => oauth.metadata()],
    ['POST', '/oauth/token', async (ctx) => {
      const { status, body, headers } = await oauth.token(ctx.req, ctx.body)
      sendJson(ctx.res, body, status, { Pragma: 'no-cache', ...headers })
    }],

    // send history
    ['GET', '/apps/:id/messages', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id)
      const q = ctx.query
      const status = q.get('status') || null
      if (status && !MESSAGE_STATUSES.includes(status)) throw httpError(400, `status is one of ${MESSAGE_STATUSES.join(', ')}`)
      return (await repo.messages(app.id, {
        limit: q.get('limit'), before: msParam(q.get('before')), status, template: q.get('template') || null,
        q: String(q.get('q') || '').trim().slice(0, 200) || null, since: msParam(q.get('since')), until: msParam(q.get('until')),
      })).map(messageView)
    }],
    ['GET', '/apps/:id/messages/templates', async (ctx) => repo.messageTemplates((await appFor(ctx, ctx.params.id)).app.id)],
    ['GET', '/apps/:id/messages/:mid', async (ctx) => {
      const { message: m } = await messageOf(ctx)
      return { ...await detailView(m), html: m.payload.html, text: m.payload.text }
    }],
    ['POST', '/apps/:id/messages/:mid/retry', async (ctx) => {
      const { app, user, message: m } = await messageOf(ctx, 'admin')
      if (m.status !== 'failed') throw httpError(409, `Only failed messages are retried (this one is ${m.status})`)
      if (m.payload?.purged) throw httpError(409, 'The content of this message was purged (retention): it cannot be sent again')
      if (!await mailServices.smtpOf(app, m.payload.service)) throw httpError(409, NO_SERVICE)
      if (!await repo.retryMessage(app.id, m.id)) throw httpError(409, 'The message changed meanwhile: reload it')
      log?.(`✉ ${m.id} retried by ${user.email}`)
      setImmediate(() => sender.tick().catch(e => log?.(e)))
      return messageView(await repo.message(app.id, m.id))
    }],
    // sends per status and per day (dashboard)
    ['GET', '/apps/:id/stats', async (ctx) => {
      const { app } = await appFor(ctx, ctx.params.id)
      const days = Math.min(Math.max(Math.trunc(Number(ctx.query.get('days')) || 7), 1), 90)
      // `since`: where the first day starts (the console sends its local midnight); else `days` × 24 h ago
      const since = msParam(ctx.query.get('since')) ?? Date.now() - days * DAY
      const s = await repo.messageStats(app.id, { since, days })
      return { since, days, totals: s.totals, perDay: s.perDay, failures: s.failures.map(messageView) }
    }],

    // send API (API keys)
    ['POST', '/v1/send', async (ctx) => {
      const { app, key, client } = await apiKeyApp(ctx.req, 'send')
      const { message, replayed, warnings } = await sender.enqueue(app, ctx.body, { apiKeyId: key.id, apiClientId: client?.id ?? null, idempotencyKey: ctx.req.headers['idempotency-key'] })
      ctx.status = replayed ? 200 : 202
      return { ...messageView(message), warnings: warnings?.length ? warnings : undefined }
    }],
    ['POST', '/v1/render', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req, 'render')
      const b = await sender.build(app, { to: 'render@example.com', ...ctx.body })
      return { subject: b.subject, html: b.html, text: b.text, locale: b.locale, version: b.version, attachments: b.attachments?.names ?? b.attachments?.list?.map(a => a.filename) ?? [], warnings: b.warnings }
    }],
    ['GET', '/v1/messages/:mid', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req, 'read')
      const m = await repo.message(app.id, ctx.params.mid)
      if (!m) throw httpError(404, 'Message not found')
      return detailView(m)
    }],
    // bounces from a provider's webhook ({ messageId | smtpMessageId, recipient, status, reason }) or from a mail
    // server that pipes the notification ({ raw })
    ['POST', '/v1/bounces', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req, 'send')
      const b = ctx.body
      let bounce
      if (b.raw !== undefined) {
        bounce = await parseBounce(String(b.raw))
        if (!bounce) throw httpError(400, '`raw` is not a delivery status notification (RFC 3464)')
      } else {
        const address = bareAddress(b.recipient)
        if (!address || !(b.messageId || b.smtpMessageId)) throw httpError(400, 'Send `recipient` and `messageId` (or `smtpMessageId`), or `raw`')
        const status = b.status == null || b.status === '' ? null : enhancedStatus(b.status)
        if (b.status && !status) throw httpError(400, '`status` is an enhanced status code, e.g. 5.1.1')
        bounce = { messageId: b.messageId, smtpMessageId: b.smtpMessageId, recipients: [{ addresses: [address], status, reason: String(b.reason ?? '') }] }
      }
      const { message, recorded } = await bounces.report(app, bounce, 'api')
      if (!message) throw httpError(404, 'Message not found')
      return { messageId: message.id, recorded }
    }],
    ['GET', '/v1/suppressions', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req, 'read')
      return (await repo.suppressions(app.id, { limit: ctx.query.get('limit'), q: ctx.query.get('q') })).map(suppressionView)
    }],
    ['DELETE', '/v1/suppressions/:address', async (ctx) => allowAgain((await apiKeyApp(ctx.req, 'send')).app, ctx.params.address)],
    // versions of a hosted template (to pick one for /v1/send { version })
    ['GET', '/v1/versions', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req, 'read')
      const ws = await workspaces.get(app.id)
      const r = await listVersions(ws.project, ctx.query.get('template'), 'template', { limit: ctx.query.get('limit') })
      return { available: r.available, versions: r.versions.map(v => ({ number: v.number, rev: v.rev, short: v.short, message: v.message, author: v.author, date: v.date })) }
    }],
    // data contract of a hosted template as JSON Schema (what /v1/send expects in `data`)
    ['GET', '/v1/schema', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req, 'read')
      const ws = await workspaces.get(app.id)
      const schema = await templateSchema(ws.project, ctx.query.get('template'), { version: ctx.query.get('version') || undefined })
      if (!schema) throw httpError(404, `${ctx.query.get('template')} declares no data contract (data: in its frontmatter)`)
      return schema
    }],
    ['GET', '/v1/templates', async (ctx) => {
      const { app } = await apiKeyApp(ctx.req, 'read')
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
      // the editor lives at /editor/: its relative calls (api/, static/, preview/, auth/) reach the root routes
      if (/^\/editor\/(api|static|preview|auth)\//.test(url.pathname)) {
        url.pathname = url.pathname.slice(7)
        req.url = url.pathname + url.search // (the workspace's handler reads req.url)
      }
      // the send API and the token endpoint take no cookies (bearer tokens, client assertions)
      const isApiV1 = url.pathname.startsWith('/v1/') || url.pathname === '/oauth/token' || url.pathname.startsWith('/.well-known/')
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
        return serveConsole(res, `Set up ${config.appName}`)
      }
      // (the setup page needs the console's scripts and styles)
      const consoleAsset = req.method === 'GET' && (url.pathname.startsWith('/assets/') || url.pathname === '/favicon.svg')
      if (inSetup && !isApiV1 && !consoleAsset && url.pathname !== '/healthz' && !url.pathname.startsWith('/setup/')) {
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
        ctx.body = !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? {}
          : /^application\/x-www-form-urlencoded/i.test(req.headers['content-type'] || '') ? await readForm(req, 64 * 1024)
            : await readJson(req, isApiV1 ? 40 * 1024 * 1024 : 2 * 1024 * 1024)
        const out = await r.fn(ctx)
        if (!res.headersSent) sendJson(res, out, ctx.status)
        return
      }
      if (req.method === 'GET' && !isApiV1 && !/^\/(auth|apps|api|instance|oauth|setup)(\/|$)/.test(url.pathname)) return servePage(ctx, url)
      throw httpError(404, 'Route not found')
    } catch (err) {
      if (!err.status) log?.(err)
      if (!res.headersSent) sendJson(res, { error: err.status ? err.message : 'Internal error', ...(err.status && err.details ? { details: err.details } : {}) }, err.status || 500)
      else res.end()
    }
  }

  // ── pages: the editor at /editor/, the console everywhere else ──
  /** Console pages → whether they need a session (the console shows its own "not found" for other paths) */
  const CONSOLE_PAGES = { '/': true, '/history/': true, '/admin/': true, '/account/': true, '/login/': false }
  const CONSOLE_TITLES = { '/': 'Dashboard', '/history/': 'Send history', '/admin/': 'Admin', '/account/': 'Account', '/login/': 'Sign in' }
  function servePage(ctx, url) {
    const { res } = ctx
    const p = url.pathname
    const signIn = (next) => redirect(res, `/login/?next=${encodeURIComponent(next)}`)
    if (p === '/editor') return redirect(res, '/editor/')
    if (p.startsWith('/editor/')) {
      const rest = p.slice('/editor'.length)
      const isAsset = /\.[a-z0-9]+$/i.test(rest)
      if (!isAsset && !ctx.auth) return signIn('/editor/')
      return serveEditor(res, rest, editorDist)
    }
    if (p.startsWith('/assets/') || p === '/favicon.svg') return serveEditor(res, p, editorDist)
    // `/login` → `/login/`
    if (!p.endsWith('/') && CONSOLE_PAGES[`${p}/`] !== undefined) return redirect(res, `${p}/${url.search}`)
    if (p === '/login/' && ctx.auth) {
      const next = url.searchParams.get('next') || '/'
      return redirect(res, /^\/(?![/\\])/.test(next) ? next : '/') // a path of this site only
    }
    if (CONSOLE_PAGES[p] && !ctx.auth) return signIn(p)
    if (CONSOLE_PAGES[p] === undefined) {
      if (!ctx.auth) return signIn(p)
      return serveConsole(res, `Page not found · ${config.appName}`, 404)
    }
    return serveConsole(res, `${CONSOLE_TITLES[p]} · ${config.appName}`)
  }

  /** The console's page (built with the editor): `<base href="/">` makes its relative assets work on every path */
  function serveConsole(res, title, status = 200) {
    const file = path.join(editorDist, 'console.html')
    if (!fs.existsSync(file)) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('The console is not built: run `npm run build`')
    }
    const html = fs.readFileSync(file, 'utf8')
      .replace('<head>', '<head>\n  <base href="/" />')
      .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(title)}</title>`)
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
    res.end(html)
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
    oauth,
    systemSmtp,
    /** Whether an application has something to send with */
    canSend: async (slug) => { const app = await repo.appBySlug(slug); return !!(app && await mailServices.smtpOf(app)) },
    repo,
    mailer,
    sender,
    bounces,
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
      await bounces.stop()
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
