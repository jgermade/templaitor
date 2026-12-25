// Hosted service: login, applications, roles, app-scoped editor API, send API and storage drivers.
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import nodeCrypto from 'node:crypto'
import { loadServiceConfig } from '../src/service/config.js'
import { createService } from '../src/service/app.js'
import { isPrivateAddress, safeFetch } from '../src/service/netguard.js'
import { encrypt, decrypt, hashToken } from '../src/service/crypto.js'
import { MIGRATIONS } from '../src/service/db/migrations.js'
import { SignJWT, UnsecuredJWT, exportJWK, exportPKCS8, exportSPKI, generateKeyPair } from 'jose'
import { listEngines, resetEngineCache, setPdfSandbox, closePdfBrowser } from '../src/engine/pdf.js'

const SECRET = 'test-secret-0123456789-0123456789-abcdef'

// Postgres runs only when a server is given: TEMPLAITOR_TEST_POSTGRES_URL=postgres://user@host:port/postgres
const PG_URL = process.env.TEMPLAITOR_TEST_POSTGRES_URL
const DRIVERS = [['sqlite', null], ...(PG_URL ? [['postgres', PG_URL]] : [])]

/** A fresh, empty Postgres database for one service instance (dropped by close()) */
async function freshPostgres(adminUrl) {
  const { default: pg } = await import('pg')
  const name = `tpl_test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  await admin.query(`CREATE DATABASE ${name}`)
  await admin.end()
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  return {
    url: url.href,
    async drop() {
      const c = new pg.Client({ connectionString: adminUrl })
      await c.connect()
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await c.end()
    },
  }
}

async function startService(overrides = {}, pgAdminUrl = null) {
  const pgDb = pgAdminUrl ? await freshPostgres(pgAdminUrl) : null
  if (pgDb) overrides = { ...overrides, database: { driver: 'postgres', url: pgDb.url } }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-svc-'))
  const sent = []
  let failNext = null
  const transportFactory = () => ({
    sendMail: async (msg) => {
      if (failNext) { const e = failNext; failNext = null; throw e }
      sent.push(msg)
      return { messageId: `<${sent.length}@test>` }
    },
  })
  const server = http.createServer()
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const config = loadServiceConfig({ cwd: dataDir, env: {}, overrides: { secret: SECRET, dataDir, baseUrl, owner: 'owner@example.com', trustProxy: true, ...overrides } })
  // service emails (codes, invitations): recorded with the SMTP they went through; host down.example.com fails
  const mails = []
  const mailTransportFactory = (smtp) => ({
    sendMail: async (msg) => {
      if (smtp?.host === 'down.example.com') throw new Error('connect ECONNREFUSED down.example.com:587')
      mails.push({ ...msg, smtp })
      return {}
    },
  })
  // jwks_uri of API clients: served from this map (tests put JWKS in it); counts the fetches
  const jwks = new Map()
  const jwksFetches = []
  const jwksFetch = async (url) => {
    jwksFetches.push(url)
    if (!jwks.has(url)) throw new Error(`no JWKS at ${url}`)
    return structuredClone(jwks.get(url))
  }
  const service = await createService(config, { transportFactory, mailTransportFactory, jwksFetch, jwksRefreshMs: 0, log: process.env.DEBUG_SVC ? console.log : null })
  // self-service: anyone signed in creates applications (the owner-only default is tested on its own)
  if (!await service.setup.needsSetup()) await service.repo.setSetting('appCreation', 'anyone')
  server.on('request', service.handler)
  return {
    service, baseUrl, sent, mails, config, jwks, jwksFetches,
    failWith: (e) => { failNext = e },
    async close() { await service.close(); await new Promise(r => server.close(r)); await pgDb?.drop() },
  }
}

/** Minimal cookie-keeping client */
function client(svc) {
  let cookies = {}
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(svc.baseUrl + url, {
      method,
      headers: {
        Origin: svc.baseUrl,
        Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';')
      const [k, v] = kv.split('=')
      if (/Max-Age=0/.test(c)) delete cookies[k]; else cookies[k] = v
    }
    const type = res.headers.get('content-type') || ''
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer())
    return { status: res.status, data, headers: res.headers }
  }
  return {
    get: (u, h) => call('GET', u, undefined, h),
    post: (u, b = {}, h) => call('POST', u, b, h),
    put: (u, b = {}, h) => call('PUT', u, b, h),
    patch: (u, b = {}, h) => call('PATCH', u, b, h),
    del: (u, b = {}, h) => call('DELETE', u, b, h),
    /** A page as the browser gets it (no redirects followed) */
    async page(url) {
      const res = await fetch(svc.baseUrl + url, { redirect: 'manual', headers: { Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') } })
      return { status: res.status, location: res.headers.get('location'), type: res.headers.get('content-type') || '', text: await res.text() }
    },
    async login(email) {
      // (each sign-in from its own address: the per-IP limit of sign-in codes is not what these tests check)
      const ip = { 'X-Forwarded-For': `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }
      assert.equal((await call('POST', '/auth/code', { email }, ip)).status, 200)
      const mail = svc.service.mailer.outbox.findLast(m => m.to === email)
      const code = mail.text.match(/\b(\d{6})\b/)[1]
      const r = await call('POST', '/auth/code/verify', { email, code }, ip)
      assert.equal(r.status, 200, JSON.stringify(r.data))
    },
  }
}

for (const [driver, pgUrl] of DRIVERS) describe(`hosted service on ${driver}`, () => {
  let svc
  before(async () => { svc = await startService({}, pgUrl) })
  after(async () => { await svc?.close() })

  test(`service (${driver}): email OTP login, wrong codes and session`, async () => {
    const c = client(svc)
    assert.equal((await c.get('/auth/session')).data.user, null)
    assert.equal((await c.get('/api/templates')).status, 401)
    await c.post('/auth/code', { email: 'Wrong@Example.com' })
    for (let i = 0; i < 4; i++) assert.equal((await c.post('/auth/code/verify', { email: 'wrong@example.com', code: '000000x' })).status, 400)
    const fifth = await c.post('/auth/code/verify', { email: 'wrong@example.com', code: '000000x' })
    assert.match(fifth.data.error, /request a new one/)
    // even the right code is refused after 5 attempts
    const code = svc.service.mailer.outbox.findLast(m => m.to === 'wrong@example.com').text.match(/\b(\d{6})\b/)[1]
    assert.equal((await c.post('/auth/code/verify', { email: 'wrong@example.com', code })).status, 400)

    await c.login('ada@example.com')
    const s = (await c.get('/auth/session')).data
    assert.equal(s.user.email, 'ada@example.com')
    assert.deepEqual(s.apps, [])
    assert.equal((await c.get('/api/templates')).status, 409) // no application yet
    await c.post('/auth/logout')
    assert.equal((await c.get('/auth/session')).data.user, null)
  })

  test(`service (${driver}): the list of passkeys says who keeps each one and where it was created`, async () => {
    const { repo } = svc.service
    const c = client(svc)
    await c.login('keys@example.com')
    const { id: userId } = await repo.userByEmail('keys@example.com')
    await repo.addPasskey({ userId, credentialId: 'c1', publicKey: 'k', counter: 0, name: 'Mine', aaguid: 'ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4', synced: true, browser: 'Chrome', os: 'Mac' })
    await repo.addPasskey({ userId, credentialId: 'c2', publicKey: 'k', counter: 0 }) // as those created before 0.3.3
    const list = async () => Object.fromEntries((await c.get('/auth/passkeys')).data.map(({ id, created_at, ...p }) => [p.name, p]))
    assert.deepEqual(await list(), {
      Mine: { name: 'Mine', last_used_at: null, provider: 'Google Password Manager', browser: 'Chrome', os: 'Mac', synced: true },
      Passkey: { name: 'Passkey', last_used_at: null, provider: null, browser: null, os: null, synced: null },
    })
    await repo.usePasskey((await repo.passkeyByCredentialId('c2')).id, { counter: 1, synced: false })
    const { Passkey: used } = await list()
    assert.equal(used.synced, false, 'known from the first sign-in')
    assert.equal(typeof used.last_used_at, 'number')
  })

  test(`service (${driver}): applications, app-scoped editor, roles and CSRF`, async () => {
    const ada = client(svc)
    await ada.login('ada@example.com')
    const app = (await ada.post('/apps', { name: 'Acme Corp', starter: 'demo' })).data
    assert.equal(app.slug, 'acme-corp')
    assert.equal(app.role, 'admin')
    const tpls = (await ada.get('/api/templates')).data
    assert.ok(tpls.some(t => t.id === 'orders/order-confirmation'))
    const blank = (await ada.post('/apps', { name: 'Acme Corp' })).data
    assert.equal(blank.slug, 'acme-corp-2')
    assert.deepEqual((await ada.get('/api/templates')).data.map(t => t.id), ['general/welcome'])
    await ada.post(`/apps/${app.id}/activate`)

    // cross-site writes are blocked
    assert.equal((await ada.post('/apps', { name: 'x' }, { Origin: 'https://evil.example' })).status, 403)

    // roles are member and admin (viewer, editor and owner are gone)
    assert.equal((await ada.post(`/apps/${app.id}/invitations`, { email: 'bob@example.com', role: 'viewer' })).status, 400)
    // invite a member: edits templates, no application settings
    const inv = await ada.post(`/apps/${app.id}/invitations`, { email: 'bob@example.com' })
    assert.equal(inv.data.role, 'member')
    assert.equal(inv.status, 200)
    assert.match(svc.service.mailer.outbox.findLast(m => m.to === 'bob@example.com').subject, /invited you to Acme Corp/)
    const bob = client(svc)
    await bob.login('bob@example.com')
    const bs = (await bob.get('/auth/session')).data
    assert.equal(bs.activeApp.slug, 'acme-corp')
    assert.equal(bs.activeApp.role, 'member')
    assert.equal(bs.user.owner, false)
    const tpl = (await bob.get('/api/template?id=orders/order-confirmation')).data
    assert.equal((await bob.post('/api/preview', { ...tpl, lang: 'en', mode: 'preview' })).status, 200)
    assert.equal((await bob.put('/api/template', { ...tpl, mjml: tpl.mjml.replace('layout:', '# edited\nlayout:') })).status, 200)
    assert.equal((await bob.get(`/apps/${app.id}/keys`)).status, 403)
    assert.equal((await bob.patch(`/apps/${app.id}`, { name: 'Mine' })).status, 403)
    assert.equal((await bob.get(`/apps/${blank.id}`)).status, 404) // not a member
    const members = (await ada.get(`/apps/${app.id}/members`)).data.members
    const bobId = members.find(m => m.email === 'bob@example.com').id
    const adaId = members.find(m => m.email === 'ada@example.com').id
    // a member cannot change roles
    assert.equal((await bob.patch(`/apps/${app.id}/members/${adaId}`, { role: 'member' })).status, 403)

    // promote to admin → application settings
    assert.equal((await ada.patch(`/apps/${app.id}/members/${bobId}`, { role: 'owner' })).status, 400)
    assert.equal((await ada.patch(`/apps/${app.id}/members/${bobId}`, { role: 'admin' })).status, 200)
    assert.equal((await bob.get(`/apps/${app.id}/keys`)).status, 200)
    // and back; members leave on their own
    assert.equal((await bob.patch(`/apps/${app.id}/members/${bobId}`, { role: 'member' })).status, 200)
    assert.equal((await bob.get(`/apps/${app.id}/keys`)).status, 403)
    assert.equal((await bob.del(`/apps/${app.id}/members/${adaId}`)).status, 403)
    assert.equal((await bob.del(`/apps/${app.id}/members/${bobId}`)).status, 200)
    assert.equal((await bob.get(`/apps/${app.id}`)).status, 404)
  })

  test(`service (${driver}): the instance owner administers every application; app-creation policy; ownership transfer`, async () => {
    const ada = client(svc)
    await ada.login('ada@example.com')
    const own = client(svc)
    await own.login('owner@example.com')
    const theirs = (await ada.post('/apps', { name: 'Ada Labs' })).data
    let s = (await own.get('/auth/session')).data
    assert.equal(s.user.owner, true)
    assert.equal(s.canCreateApps, true)
    // every application, as an admin, without a membership
    assert.ok(s.apps.length >= 1 && s.apps.every(a => a.role === 'admin'))
    assert.equal((await own.get(`/apps/${theirs.id}/keys`)).status, 200)
    assert.equal((await own.post(`/apps/${theirs.id}/activate`)).status, 200)
    assert.deepEqual((await own.get('/api/templates')).data.map(t => t.id), ['general/welcome'])
    assert.ok(!(await own.get(`/apps/${theirs.id}/members`)).data.members.some(m => m.email === 'owner@example.com'))

    // instance settings: owner only
    assert.equal((await ada.get('/instance')).status, 403)
    assert.equal((await ada.patch('/instance', { appCreation: 'anyone' })).status, 403)
    assert.equal((await own.patch('/instance', { appCreation: 'everyone' })).status, 400)
    const inst = (await own.patch('/instance', { appCreation: 'owner' })).data
    assert.equal(inst.appCreation, 'owner')
    assert.equal(inst.owner.email, 'owner@example.com')
    assert.equal(inst.apps.find(a => a.id === theirs.id).members, 1)
    // owner-only creation: others neither create nor delete applications
    assert.equal((await ada.get('/auth/session')).data.canCreateApps, false)
    assert.match((await ada.post('/apps', { name: 'Nope' })).data.error, /Only the owner/)
    assert.equal((await ada.del(`/apps/${theirs.id}`, { confirm: theirs.slug })).status, 403)
    const made = (await own.post('/apps', { name: 'Owned' })).data
    assert.equal(made.role, 'admin')
    assert.equal((await own.del(`/apps/${made.id}`, { confirm: made.slug })).status, 200)
    // self-service again: admins delete their applications
    await own.patch('/instance', { appCreation: 'anyone' })
    const temp = (await ada.post('/apps', { name: 'Temp' })).data
    assert.equal((await ada.del(`/apps/${temp.id}`, { confirm: temp.slug })).status, 200)

    // ownership transfer: to an existing account only
    assert.equal((await own.post('/instance/owner', { email: 'nobody@example.com' })).status, 404)
    assert.equal((await own.post('/instance/owner', { email: 'owner@example.com' })).status, 409)
    assert.equal((await ada.post('/instance/owner', { email: 'ada@example.com' })).status, 403)
    assert.equal((await own.post('/instance/owner', { email: 'Ada@Example.com' })).data.owner.email, 'ada@example.com')
    assert.equal((await own.get('/instance')).status, 403)
    assert.equal((await own.get(`/apps/${theirs.id}/keys`)).status, 404) // no membership there
    s = (await ada.get('/auth/session')).data
    assert.equal(s.user.owner, true)
    assert.equal((await ada.post('/instance/owner', { email: 'owner@example.com' })).status, 200)
    assert.equal((await svc.service.repo.owner()).email, 'owner@example.com')
    assert.equal((await ada.get('/instance')).status, 403)
  })

  test(`service (${driver}): pages — the console (login, dashboard, account) and the editor at /editor/`, async () => {
    const c = client(svc)
    // signed out: every page sends to the sign-in page, which comes back afterwards
    assert.equal((await c.page('/')).location, '/login/?next=%2F')
    assert.equal((await c.page('/account/')).location, '/login/?next=%2Faccount%2F')
    assert.equal((await c.page('/history/')).location, '/login/?next=%2Fhistory%2F')
    assert.equal((await c.page('/admin/')).location, '/login/?next=%2Fadmin%2F')
    assert.equal((await c.page('/editor/')).location, '/login/?next=%2Feditor%2F')
    assert.equal((await c.page('/login')).location, '/login/')
    assert.equal((await c.page('/editor')).location, '/editor/')
    const login = await c.page('/login/')
    assert.equal(login.status, 200)
    assert.match(login.text, /<base href="\/" \/>/)
    assert.match(login.text, /<title>Sign in · templaitor<\/title>/)
    // the console's and the editor's scripts load without a session
    const consoleJs = login.text.match(/src="\.\/(assets\/console-[^"]+\.js)"/)[1]
    assert.match((await c.page(`/${consoleJs}`)).type, /javascript/)

    await c.login('pat@example.com')
    assert.equal((await c.page('/login/?next=/editor/')).location, '/editor/')
    assert.equal((await c.page('/login/?next=//evil.example/')).location, '/', 'no open redirect')
    assert.equal((await c.page('/login/?next=/\\evil.example/')).location, '/', 'no open redirect')
    assert.match((await c.page('/')).text, /<title>Dashboard · templaitor<\/title>/)
    assert.match((await c.page('/account/')).text, /<title>Account · templaitor<\/title>/)
    assert.match((await c.page('/history/')).text, /<title>Send history · templaitor<\/title>/)
    assert.match((await c.page('/admin/')).text, /<title>Admin · templaitor<\/title>/)
    assert.equal((await c.page('/history')).location, '/history/')
    const missing = await c.page('/nothing-here/')
    assert.equal(missing.status, 404)
    assert.match(missing.text, /Page not found/)
    // the editor, and its relative API calls under /editor/
    const editor = await c.page('/editor/')
    assert.equal(editor.status, 200)
    const editorJs = editor.text.match(/src="\.\/(assets\/index-[^"]+\.js)"/)[1]
    assert.match((await c.page(`/editor/${editorJs}`)).type, /javascript/)
    await c.post('/apps', { name: 'Pages' })
    const viaEditor = await c.get('/editor/api/templates')
    assert.deepEqual(viaEditor.data.map?.(t => t.id), ['general/welcome'], `${viaEditor.status} ${viaEditor.headers.get('content-type')} ${String(viaEditor.data).slice(0, 200)}`)
    assert.equal((await c.get('/editor/auth/session')).data.user.email, 'pat@example.com')
    // JSON routes stay JSON
    assert.equal((await c.get('/apps/nope')).status, 404)
    assert.match((await c.page('/api/nope')).type, /json/)
  })

  test(`service (${driver}): API clients with private_key_jwt — token endpoint, scopes, replay, rotation, revocation`, async () => {
    const ada = client(svc)
    await ada.login('jo@example.com')
    const app = (await ada.post('/apps', { name: 'Jwt Co' })).data
    await ada.post(`/apps/${app.id}/services`, { name: 'Main', host: 'smtp.jwt.test', from: 'Jwt <no-reply@jwt.test>' })
    const tokenUrl = `${svc.baseUrl}/oauth/token`
    const meta = (await fetch(`${svc.baseUrl}/.well-known/oauth-authorization-server`).then(r => r.json()))
    assert.equal(meta.token_endpoint, tokenUrl)
    assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['private_key_jwt'])
    assert.ok(!meta.token_endpoint_auth_signing_alg_values_supported.some(a => a === 'none' || a.startsWith('HS')))

    // register a client with a PEM public key (ES256)
    const es = await generateKeyPair('ES256', { extractable: true })
    assert.equal((await ada.post(`/apps/${app.id}/clients`, { name: 'x', keys: [await exportPKCS8(es.privateKey)] })).status, 400, 'private keys are refused')
    const weak = nodeCrypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'pem' })
    assert.equal((await ada.post(`/apps/${app.id}/clients`, { name: 'x', keys: [weak] })).status, 400, 'short RSA keys are refused')
    assert.equal((await ada.post(`/apps/${app.id}/clients`, { name: 'x', keys: [{ kty: 'oct', k: 'c2VjcmV0' }] })).status, 400, 'symmetric keys are refused')
    assert.equal((await ada.post(`/apps/${app.id}/clients`, { name: 'x', scopes: ['admin'], keys: [await exportSPKI(es.publicKey)] })).status, 400)
    const created = await ada.post(`/apps/${app.id}/clients`, { name: 'Backend', scopes: ['send', 'read'], keys: [await exportSPKI(es.publicKey)] })
    assert.equal(created.status, 201, JSON.stringify(created.data))
    const c = created.data
    assert.match(c.id, /^tplc_/)
    assert.deepEqual(c.scopes, ['send', 'read'])
    assert.equal(c.keys.length, 1)
    const kid = c.keys[0].kid
    // admins only
    const outsider = client(svc)
    await outsider.login('mallory@example.com')
    assert.equal((await outsider.get(`/apps/${app.id}/clients`)).status, 404)

    const assertion = (claims = {}, { key = es.privateKey, alg = 'ES256', header = { kid } } = {}) => new SignJWT({ jti: crypto.randomUUID(), ...claims })
      .setProtectedHeader({ alg, ...header }).setIssuer(claims.iss ?? c.id).setSubject(claims.sub ?? c.id).setAudience(claims.aud ?? tokenUrl)
      .setIssuedAt().setExpirationTime(claims.exp ?? '2m').sign(key)
    const token = (form) => fetch(tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) })
      .then(async r => ({ status: r.status, data: await r.json(), headers: r.headers }))
    const grant = (jwt, extra = {}) => token({ grant_type: 'client_credentials', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: jwt, ...extra })

    const jwt = await assertion()
    const t = await grant(jwt)
    assert.equal(t.status, 200, JSON.stringify(t.data))
    assert.equal(t.data.token_type, 'Bearer')
    assert.equal(t.data.expires_in, 900)
    assert.equal(t.data.scope, 'send read')
    assert.equal(t.headers.get('cache-control'), 'no-store')
    const bearer = { Authorization: `Bearer ${t.data.access_token}` }
    const api = (method, url, body, token = bearer) => fetch(svc.baseUrl + url, { method, headers: { ...token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
      .then(async r => ({ status: r.status, data: await r.json() }))
    assert.deepEqual((await api('GET', '/v1/templates')).data.map(x => x.id), ['general/welcome'])
    assert.equal((await api('POST', '/v1/render', { template: 'general/welcome', lang: 'en' })).status, 403, 'no render scope')
    const sent = await api('POST', '/v1/send', { template: 'general/welcome', lang: 'en', to: 'x@example.com', data: { name: 'X' } })
    assert.equal(sent.status, 202, JSON.stringify(sent.data))
    const logged = (await ada.get(`/apps/${app.id}/messages/${sent.data.id}`)).data
    assert.deepEqual(logged.sentBy, { client: c.id })
    assert.ok((await ada.get(`/apps/${app.id}/clients/${c.id}`)).data.lastUsedAt)

    // refused assertions: replayed, wrong audience, too long-lived, expired, unsigned, HMAC, unknown key, wrong issuer
    const refused = async (p, label) => {
      const r = await grant(await p)
      assert.equal(r.status, 401, `${label}: ${JSON.stringify(r.data)}`)
      assert.equal(r.data.error, 'invalid_client', label)
    }
    await refused(jwt, 'replayed jti')
    await refused(assertion({ aud: 'https://elsewhere.example/oauth/token' }), 'wrong aud')
    await refused(assertion({ exp: '1h' }), 'lives too long')
    await refused(assertion({ exp: Math.floor(Date.now() / 1000) - 120 }), 'expired')
    await refused(new UnsecuredJWT({ jti: 'u1' }).setIssuer(c.id).setSubject(c.id).setAudience(tokenUrl).setExpirationTime('2m').encode(), 'alg none')
    await refused(assertion({}, { key: new TextEncoder().encode('x'.repeat(32)), alg: 'HS256' }), 'HS256')
    const other = await generateKeyPair('ES256')
    await refused(assertion({}, { key: other.privateKey }), 'wrong key')
    await refused(assertion({}, { key: other.privateKey, header: { kid: 'unknown' } }), 'unknown kid')
    await refused(assertion({ iss: 'tplc_nobody', sub: 'tplc_nobody' }), 'unknown client')
    await refused(assertion({ sub: 'someone' }), 'sub differs from iss')
    assert.equal((await grant(await assertion(), { client_id: 'tplc_other' })).status, 401)
    // scopes: a subset is fine, more is not
    const narrow = await grant(await assertion(), { scope: 'read' })
    assert.equal(narrow.data.scope, 'read')
    assert.equal((await api('POST', '/v1/send', { template: 'general/welcome', lang: 'en', to: 'x@example.com' }, { Authorization: `Bearer ${narrow.data.access_token}` })).status, 403)
    assert.equal((await grant(await assertion(), { scope: 'send render' })).data.error, 'invalid_scope')
    assert.equal((await token({ grant_type: 'password', username: 'a' })).data.error, 'unsupported_grant_type')
    // JSON bodies work too
    const viaJson = await fetch(tokenUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: 'client_credentials', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: await assertion() }) })
    assert.equal(viaJson.status, 200)

    // key rotation: add an RSA key (JWK, PS256), drop the old one
    const rsa = await generateKeyPair('PS256', { extractable: true })
    const rsaJwk = { ...await exportJWK(rsa.publicKey), kid: 'rsa-2027' }
    assert.equal((await ada.post(`/apps/${app.id}/clients/${c.id}/keys`, { key: rsaJwk })).status, 201)
    assert.equal((await ada.post(`/apps/${app.id}/clients/${c.id}/keys`, { key: rsaJwk })).status, 409, 'same kid twice')
    let view = (await ada.get(`/apps/${app.id}/clients/${c.id}`)).data
    assert.deepEqual(view.keys.map(k => k.kid), [kid, 'rsa-2027'])
    assert.equal((await ada.del(`/apps/${app.id}/clients/${c.id}/keys/${view.keys[0].id}`)).status, 200)
    await refused(assertion(), 'removed key')
    assert.equal((await grant(await assertion({}, { key: rsa.privateKey, alg: 'PS256', header: { kid: 'rsa-2027' } }))).status, 200)
    view = (await ada.get(`/apps/${app.id}/clients/${c.id}`)).data
    assert.equal((await ada.del(`/apps/${app.id}/clients/${c.id}/keys/${view.keys[0].id}`)).status, 409, 'the last key stays')

    // disabling revokes the issued tokens and refuses new assertions
    const live = (await grant(await assertion({}, { key: rsa.privateKey, alg: 'PS256', header: { kid: 'rsa-2027' } }))).data.access_token
    assert.equal((await ada.patch(`/apps/${app.id}/clients/${c.id}`, { enabled: false })).data.enabled, false)
    assert.equal((await api('GET', '/v1/templates', null, { Authorization: `Bearer ${live}` })).status, 401)
    await refused(assertion({}, { key: rsa.privateKey, alg: 'PS256', header: { kid: 'rsa-2027' } }), 'disabled client')
    assert.equal((await ada.patch(`/apps/${app.id}/clients/${c.id}`, { enabled: true })).data.enabled, true)
    assert.equal((await grant(await assertion({}, { key: rsa.privateKey, alg: 'PS256', header: { kid: 'rsa-2027' } }))).status, 200)

    // jwks_uri: fetched once and cached; an unknown kid refetches it (rotation at the client's side)
    const ed1 = await generateKeyPair('EdDSA', { extractable: true })
    const uri = `https://keys.example.test/${app.id}/jwks.json`
    svc.jwks.set(uri, { keys: [{ ...await exportJWK(ed1.publicKey), kid: 'ed-1', use: 'sig' }] })
    assert.equal((await ada.post(`/apps/${app.id}/clients`, { name: 'Remote', jwksUri: 'http://keys.example.test/jwks.json' })).status, 400, 'https only')
    const remote = (await ada.post(`/apps/${app.id}/clients`, { name: 'Remote', scopes: 'render', jwksUri: uri })).data
    assert.equal(remote.jwksUri, uri)
    const remoteAssertion = (key, kid) => assertion({ iss: remote.id, sub: remote.id }, { key, alg: 'EdDSA', header: { kid } })
    const fetchesBefore = svc.jwksFetches.filter(u => u === uri).length
    assert.equal((await grant(await remoteAssertion(ed1.privateKey, 'ed-1'))).data.scope, 'render')
    assert.equal((await grant(await remoteAssertion(ed1.privateKey, 'ed-1'))).status, 200)
    assert.equal(svc.jwksFetches.filter(u => u === uri).length - fetchesBefore, 1, 'cached')
    const ed2 = await generateKeyPair('EdDSA', { extractable: true })
    svc.jwks.set(uri, { keys: [{ ...await exportJWK(ed2.publicKey), kid: 'ed-2' }] })
    assert.equal((await grant(await remoteAssertion(ed2.privateKey, 'ed-2'))).status, 200, 'rotated at the jwks_uri')
    await refused(remoteAssertion(ed1.privateKey, 'ed-1'), 'retired remote key')
    assert.equal((await ada.post(`/apps/${app.id}/clients/${remote.id}/keys`, { key: rsaJwk })).status, 409)

    // deleting the client ends everything
    assert.equal((await ada.del(`/apps/${app.id}/clients/${c.id}`)).status, 200)
    assert.equal((await ada.get(`/apps/${app.id}/clients/${c.id}`)).status, 404)
    assert.deepEqual((await ada.get(`/apps/${app.id}/clients`)).data.map(x => x.name), ['Remote'])
  })

  test(`service (${driver}): send API — hosted template (with its PDF attachment), raw HTML, idempotency and retries`, { timeout: 120000 }, async () => {
    const ada = client(svc)
    await ada.login('ada@example.com')
    const app = (await ada.get('/apps')).data.find(o => o.slug === 'acme-corp')
    await ada.post(`/apps/${app.id}/activate`)
    const noKey = await fetch(`${svc.baseUrl}/v1/send`, { method: 'POST', body: '{}' })
    assert.equal(noKey.status, 401)

    const { key } = (await ada.post(`/apps/${app.id}/keys`, { name: 'backend' })).data
    assert.match(key, /^tpl_[A-Za-z0-9]{8}_/)
    const api = (url, body, headers = {}) => fetch(svc.baseUrl + url, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...headers },
    }).then(async r => ({ status: r.status, data: await r.json() }))

    // without SMTP the app cannot send
    assert.equal((await api('/v1/send', { to: 'x@example.com', subject: 'a', html: '<p>a</p>' })).status, 409)
    const smtp = await ada.post(`/apps/${app.id}/services`, { name: 'Main', host: 'smtp.acme.test', port: 587, user: 'acme', password: 's3cret', from: 'Acme <no-reply@acme.test>' })
    assert.equal(smtp.status, 201)
    assert.deepEqual(smtp.data, { id: smtp.data.id, name: 'Main', shared: false, host: 'smtp.acme.test', port: 587, security: 'starttls', user: 'acme', from: 'Acme <no-reply@acme.test>', hasPassword: true })
    assert.notEqual((await svc.service.repo.mailService(smtp.data.id)).smtp.passEnc, 's3cret') // encrypted at rest

    // hosted template in English, with its demo data
    const data = JSON.parse(JSON.stringify((await import('json5')).default.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../examples/demo/templates/orders/order-confirmation/order-confirmation.json5'), 'utf8'))))
    const r = await api('/v1/send', { template: 'orders/order-confirmation', lang: 'en-US', data, to: ['ada@example.com'] })
    assert.equal(r.status, 202, JSON.stringify(r.data))
    assert.equal(r.data.status, 'queued')
    assert.equal(r.data.subject, 'Order #A-1042 confirmed')
    assert.deepEqual(r.data.attachments, ['invoice-2026-0042.pdf'])
    const pdfEngine = listEngines().some(e => e.available && e.id !== 'prince')
    await svc.service.sender.tick()
    const done = (await api(`/v1/messages/${r.data.id}`)).data
    if (pdfEngine) {
      assert.equal(done.status, 'sent', done.lastError)
      const mail = svc.sent.at(-1)
      assert.equal(mail.from, 'Acme <no-reply@acme.test>')
      assert.match(mail.html, /Mechanical keyboard/)
      assert.equal(mail.attachments[0].filename, 'invoice-2026-0042.pdf')
      assert.equal(mail.attachments[0].content.subarray(0, 5).toString(), '%PDF-')
    }

    // a PDF that a11y-pdf left incomplete is not sent, nor tried again
    if (process.platform !== 'win32') {
      const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-lost-')), 'a11y-pdf')
      fs.writeFileSync(bin, `#!/bin/sh\n[ "$1" = render ] && [ "$3" = --output ] || { echo --root; exit 0; }\necho %PDF > "$4"\necho '{"lost_text":["Mechanical keyboard"]}'\nexit 1\n`, { mode: 0o755 })
      // the project says `engine: auto`: the engines that go before a11y-pdf must not be there
      const engines = { TEMPLAITOR_A11Y_PDF: bin, TEMPLAITOR_WEASYPRINT: `${bin}-none`, TEMPLAITOR_PRINCE: `${bin}-none` }
      const saved = Object.fromEntries(Object.keys(engines).map(k => [k, process.env[k]]))
      Object.assign(process.env, engines)
      resetEngineCache()
      try {
        const sent = svc.sent.length
        const lossy = await api('/v1/send', { template: 'orders/order-confirmation', lang: 'en-US', data, to: ['ada@example.com'] })
        await svc.service.sender.tick()
        const m = (await api(`/v1/messages/${lossy.data.id}`)).data
        assert.equal(m.status, 'failed')
        assert.equal(m.attempts, 1)
        assert.match(m.lastError, /left text out of the PDF.*Mechanical keyboard/)
        assert.equal(svc.sent.length, sent)
      } finally {
        for (const [k, v] of Object.entries(saved)) if (v == null) delete process.env[k]; else process.env[k] = v
        resetEngineCache()
        fs.rmSync(path.dirname(bin), { recursive: true, force: true })
      }
    }

    // render without sending; unknown language
    const rendered = (await api('/v1/render', { template: 'orders/order-confirmation', lang: 'es', data })).data
    assert.equal(rendered.subject, 'Pedido #A-1042 confirmado')
    assert.match((await api('/v1/render', { template: 'orders/order-confirmation', lang: 'fr', data })).data.error, /Language not available/)

    // data contract: data that does not match is refused (422 with the errors), nothing is queued
    const before = (await svc.service.repo.messages(app.id)).length
    const refused = await api('/v1/send', { template: 'orders/order-confirmation', lang: 'en', data: { ...data, items: 'none', first_name: undefined }, to: 'ada@example.com' })
    assert.equal(refused.status, 422)
    assert.match(refused.data.error, /does not match the contract of orders\/order-confirmation/)
    assert.deepEqual(refused.data.details.map(d => [d.path, d.message]), [['first_name', 'is required'], ['items', 'must be a list']])
    assert.equal((await svc.service.repo.messages(app.id)).length, before)
    // the contract as JSON Schema
    const schema = (await api('/v1/schema?template=orders/order-confirmation')).data
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema')
    assert.ok(schema.required.includes('items'))
    assert.equal(schema.properties.items.type, 'array')

    // raw HTML with a base64 attachment + idempotency
    const raw = { to: 'bob@example.com', subject: 'Hi', html: '<p>Hello <b>Bob</b></p>', attachments: [{ filename: 'a.txt', content: Buffer.from('hello').toString('base64') }] }
    // the first delivery attempt hits a temporary SMTP error → retried later
    svc.failWith(Object.assign(new Error('421 try later'), { responseCode: 421 }))
    const first = await api('/v1/send', raw, { 'Idempotency-Key': 'order-1' })
    const again = await api('/v1/send', raw, { 'Idempotency-Key': 'order-1' })
    assert.equal(first.status, 202)
    assert.equal(again.status, 200)
    assert.equal(again.data.id, first.data.id)
    await svc.service.sender.tick()
    let m = (await api(`/v1/messages/${first.data.id}`)).data
    assert.equal(m.status, 'queued')
    assert.equal(m.attempts, 1)
    assert.match(m.lastError, /421/)
    await svc.service.repo.db.run('UPDATE messages SET next_attempt_at = 0 WHERE id = ?', first.data.id)
    await svc.service.sender.tick()
    m = (await api(`/v1/messages/${first.data.id}`)).data
    assert.equal(m.status, 'sent')
    assert.match(svc.sent.at(-1).text, /Hello BOB|Hello Bob/)
    assert.equal(svc.sent.at(-1).attachments[0].content.toString(), 'hello')

    // HTML nested so deep that converting it to text would block the service
    assert.equal((await api('/v1/send', { ...raw, html: '<div>'.repeat(200000) })).status, 422)

    // `from` must stay in the app's domain; validation errors
    assert.equal((await api('/v1/send', { ...raw, from: 'ceo@other.test' })).status, 400)
    assert.equal((await api('/v1/send', { subject: 'x', html: '<p>x</p>', to: 'not-an-email' })).status, 400)

    // the send log is visible to members
    const log = (await ada.get(`/apps/${app.id}/messages`)).data
    assert.ok(log.length >= 2)
    // a revoked key stops working
    const keys = (await ada.get(`/apps/${app.id}/keys`)).data
    await ada.del(`/apps/${app.id}/keys/${keys[0].id}`)
    assert.equal((await api('/v1/render', raw)).status, 401)
  })

  test(`service (${driver}): send history — filters, detail, retry of a failed message and stats`, async () => {
    const ada = client(svc)
    await ada.login('hist@example.com')
    const app = (await ada.post('/apps', { name: 'History' })).data
    await ada.post(`/apps/${app.id}/services`, { name: 'Main', host: 'smtp.history.test', from: 'History <no-reply@history.test>' })
    const { key } = (await ada.post(`/apps/${app.id}/keys`, { name: 'k' })).data
    const send = (body) => fetch(`${svc.baseUrl}/v1/send`, { method: 'POST', body: JSON.stringify(body), headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } }).then(r => r.json())
    const a = await send({ to: 'Alice@Example.com', subject: 'One', html: '<p>1</p>' })
    await svc.service.sender.tick()
    // a permanent SMTP error: the message fails at once
    svc.failWith(Object.assign(new Error('550 mailbox unavailable'), { responseCode: 550 }))
    const b = await send({ to: 'bob@example.com', cc: 'carol_x@example.com', subject: 'Two', html: '<p>2</p>' })
    await svc.service.sender.tick()
    const c = await send({ template: 'general/welcome', lang: 'en', to: 'dan@example.com', data: {} })
    await svc.service.sender.tick()
    const base = `/apps/${app.id}/messages`
    const ids = async (qs = '') => (await ada.get(`${base}${qs}`)).data.map(m => m.id)

    assert.deepEqual(await ids(), [c.id, b.id, a.id])
    assert.deepEqual(await ids('?status=failed'), [b.id])
    assert.deepEqual(await ids('?status=sent'), [c.id, a.id])
    assert.equal((await ada.get(`${base}?status=lost`)).status, 400)
    assert.deepEqual(await ids('?template=general/welcome'), [c.id])
    assert.deepEqual(await ids('?q=ALICE'), [a.id], 'recipient, case-insensitive')
    assert.deepEqual(await ids('?q=carol_'), [b.id], 'cc too; _ is not a wildcard')
    assert.deepEqual(await ids('?q=%25'), [], '% is not a wildcard')
    assert.deepEqual(await ids(`?since=${Date.now() + 1000}`), [])
    assert.deepEqual(await ids(`?until=${Date.now() + 1000}&limit=1`), [c.id])
    const page1 = (await ada.get(`${base}?limit=1`)).data
    assert.deepEqual(await ids(`?before=${page1[0].createdAt}`), [b.id, a.id], 'the next page')
    assert.deepEqual((await ada.get(`${base}/templates`)).data, ['general/welcome'])

    // detail: content, attempts and error
    const failed = (await ada.get(`${base}/${b.id}`)).data
    assert.equal(failed.status, 'failed')
    assert.equal(failed.attempts, 1)
    assert.match(failed.lastError, /550/)
    assert.match(failed.html, /<p>2<\/p>/)

    // retry: admins only, failed messages only
    const mem = client(svc)
    await ada.post(`/apps/${app.id}/invitations`, { email: 'hist-member@example.com', role: 'member' })
    await mem.login('hist-member@example.com')
    assert.equal((await mem.get(`${base}/${b.id}`)).status, 200, 'members read the history')
    assert.equal((await mem.post(`${base}/${b.id}/retry`)).status, 403)
    assert.equal((await ada.post(`${base}/${a.id}/retry`)).status, 409, 'not failed')
    assert.equal((await ada.post(`${base}/nope/retry`)).status, 404)
    const retried = (await ada.post(`${base}/${b.id}/retry`)).data
    assert.equal(retried.status, 'queued')
    assert.equal(retried.attempts, 0)
    await svc.service.sender.tick()
    const resent = (await ada.get(`${base}/${b.id}`)).data
    assert.equal(resent.status, 'sent')
    assert.equal(resent.lastError, null)
    assert.equal(svc.sent.at(-1).subject, 'Two')
    // a purged message cannot be sent again
    await svc.service.repo.db.run(`UPDATE messages SET status = 'failed', payload = '{"purged":true}' WHERE id = ?`, a.id)
    assert.match((await ada.post(`${base}/${a.id}/retry`)).data.error, /purged/)

    // stats: per status, per day, latest failures
    const since = Date.now() - 2 * 86400e3 - 60e3 // (the console sends the local midnight two days ago)
    const st = (await ada.get(`/apps/${app.id}/stats?days=3&since=${since}`)).data
    assert.equal(st.days, 3)
    assert.equal(st.perDay.length, 3)
    assert.deepEqual({ sent: st.totals.sent, failed: st.totals.failed }, { sent: 2, failed: 1 })
    assert.equal(st.perDay[2].sent, 2, 'today is the last day')
    assert.equal(st.perDay[0].sent + st.perDay[1].sent, 0)
    assert.deepEqual(st.failures.map(m => m.id), [a.id])
    assert.equal((await mem.get(`/apps/${app.id}/stats`)).data.days, 7, 'members see the stats; 7 days by default')
    assert.equal((await client(svc).get(`/apps/${app.id}/stats`)).status, 401)
  })

  test(`service (${driver}): instance admin — users, system SMTP and the sign-up policy`, async () => {
    const own = client(svc)
    await own.login('owner@example.com')
    const eve = client(svc)
    await eve.login('eve@example.com')

    // users
    assert.equal((await eve.get('/instance/users')).status, 403)
    const users = (await own.get('/instance/users')).data
    const owner = users.find(u => u.email === 'owner@example.com')
    const evu = users.find(u => u.email === 'eve@example.com')
    assert.equal(owner.owner, true)
    assert.equal(evu.owner, false)
    assert.ok(evu.lastLoginAt > 0)
    assert.equal((await own.del(`/instance/users/${owner.id}`)).status, 409, 'not the owner')
    assert.equal((await eve.del(`/instance/users/${evu.id}`)).status, 403)
    assert.equal((await own.del(`/instance/users/${evu.id}`)).status, 200)
    assert.equal((await own.del(`/instance/users/${evu.id}`)).status, 404)
    assert.equal((await eve.get('/auth/session')).data.user, null, 'their sessions are gone')

    // system SMTP: stored (none in the configuration), password kept when not sent again
    assert.equal((await eve.get('/instance/smtp')).status, 401)
    assert.equal((await own.get('/instance/smtp')).data.fromConfig, false)
    assert.equal((await own.put('/instance/smtp', { host: 'bad host' })).status, 400)
    let smtp = (await own.put('/instance/smtp', { host: 'smtp.system.test', port: 465, user: 'sys', password: 'pw', from: 'templaitor <no-reply@system.test>' })).data
    assert.deepEqual(smtp, { fromConfig: false, host: 'smtp.system.test', port: 465, security: 'tls', user: 'sys', from: 'templaitor <no-reply@system.test>', hasPassword: true, apps: false, appsFromConfig: false })
    smtp = (await own.put('/instance/smtp', { ...smtp, port: 587, security: 'starttls' })).data
    assert.equal(smtp.hasPassword, true)
    assert.equal((await svc.service.systemSmtp()).pass, 'pw')
    const t = (await own.post('/instance/smtp/test', { to: 'ops@example.com' })).data
    assert.deepEqual(t, { ok: true, to: 'ops@example.com', via: 'smtp.system.test' })
    assert.equal(svc.mails.at(-1).smtp.host, 'smtp.system.test')
    assert.equal(svc.mails.at(-1).to, 'ops@example.com')
    await svc.service.repo.deleteSetting('smtp') // (the other tests read sign-in codes from the outbox)

    // sign-up policy: invite only → strangers get no code; back to open
    assert.equal((await own.get('/instance')).data.signup, 'open')
    assert.equal((await own.patch('/instance', { signup: 'closed' })).status, 400)
    assert.equal((await own.patch('/instance', { signup: 'invite' })).data.signup, 'invite')
    assert.equal((await client(svc).get('/auth/session')).data.signup, 'invite')
    const before = svc.service.mailer.outbox.length
    assert.equal((await client(svc).post('/auth/code', { email: 'stranger@example.com' }, { 'X-Forwarded-For': '10.9.9.9' })).status, 200)
    assert.equal(svc.service.mailer.outbox.length, before, 'no code for an uninvited email')
    await own.patch('/instance', { signup: 'open' })
  })

  test(`service (${driver}): two instances share the queue without double sends; retention purges old content`, { timeout: 60000 }, async () => {
    const ada = client(svc)
    await ada.login('queue@example.com')
    const app = (await ada.post('/apps', { name: 'Queue App' })).data
    await ada.post(`/apps/${app.id}/services`, { name: 'Main', host: 'smtp.queue.test', from: 'Q <no-reply@queue.test>' })
    const { key } = (await ada.post(`/apps/${app.id}/keys`, { name: 'k' })).data
    // Postgres: a second instance on the same database, with its own SMTP transport
    // (SQLite is single-instance: concurrent drains inside one instance)
    const sentB = []
    const serviceB = driver === 'sqlite' ? svc.service : await createService(svc.config, { log: null, transportFactory: () => ({ sendMail: async (m) => { sentB.push(m); return { messageId: 'b' } } }) })
    await svc.service.sender.stop() // no automatic drain: both instances drain together below
    const ids = []
    for (let i = 0; i < 12; i++) {
      const r = await fetch(`${svc.baseUrl}/v1/send`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: `n${i}@example.com`, subject: `#${i}`, html: `<p>${i}</p>` }),
      })
      ids.push((await r.json()).id)
    }
    const before = svc.sent.length
    svc.service.sender.resume()
    await Promise.all([svc.service.sender.tick(), serviceB.sender.tick(), svc.service.sender.tick(), serviceB.sender.tick()])
    const subjects = [...svc.sent.slice(before), ...sentB].map(m => m.subject).filter(s => s.startsWith('#'))
    assert.equal(subjects.length, 12, 'each message is delivered once')
    assert.equal(new Set(subjects).size, 12)
    for (const id of ids) assert.equal((await svc.service.repo.message(app.id, id)).status, 'sent')

    // retention: content of messages older than retentionDays is purged, metadata stays
    await svc.service.repo.db.run('UPDATE messages SET created_at = ? WHERE id = ?', Date.now() - 40 * 86400e3, ids[0])
    const { purged } = await svc.service.maintenance()
    assert.equal(purged, 1)
    const old = (await ada.get(`/apps/${app.id}/messages/${ids[0]}`)).data
    assert.equal(old.subject, '#0')
    assert.equal(old.html, undefined)
    assert.equal(old.purged, true)
    if (serviceB !== svc.service) await serviceB.close()
  })

  test(`service (${driver}): template versions — git commits with fs storage, database rows with db storage`, async () => {
    // fs storage: the app's folder is a git repository from the start (scaffold commits it)
    const dave = client(svc)
    await dave.login('dave@example.com')
    await dave.patch('/auth/me', { name: 'Dave' })
    const app = (await dave.post('/apps', { name: 'Versioned' })).data
    let list = (await dave.get('/api/versions?id=general/welcome')).data
    assert.equal(list.backend, 'git')
    assert.deepEqual(list.versions.map(v => v.message), ['Initial version'])
    const tpl = (await dave.get('/api/template?id=general/welcome')).data
    assert.equal((await dave.put('/api/template', { ...tpl, mjml: tpl.mjml.replace("$t('body')", 'Version two') })).status, 200)
    assert.equal((await dave.get('/api/versions?id=general/welcome')).data.dirty, true)
    const v2 = (await dave.post('/api/versions', { id: 'general/welcome', message: 'Second' })).data
    assert.equal(v2.number, 2)
    assert.equal(v2.author, 'Dave')
    assert.equal(v2.email, 'dave@example.com')
    assert.equal((await dave.post('/api/versions', { id: 'general/welcome' })).status, 409) // nothing new
    list = (await dave.get('/api/versions?id=general/welcome')).data
    const old = (await dave.get(`/api/version?id=general/welcome&rev=${list.versions[1].rev}`)).data
    assert.match(old.mjml, /\$t\('body'\)/)
    assert.equal((await dave.post('/api/versions/init', {})).status, 409)

    // send API with a pinned version: v1 renders the old text although the files hold v2 (plus an unversioned edit)
    const { key } = (await dave.post(`/apps/${app.id}/keys`, { name: 'backend' })).data
    const api = (url, body) => fetch(svc.baseUrl + url, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    }).then(async r => ({ status: r.status, data: await r.json() }))
    await dave.put('/api/template', { ...tpl, mjml: tpl.mjml.replace("$t('body')", 'Not versioned yet') })
    const render = (version) => api('/v1/render', { template: 'general/welcome', lang: 'en', ...(version === undefined ? {} : { version }) })
    assert.match((await render()).data.html, /Not versioned yet/)
    assert.equal((await render()).data.version, null)
    for (const spec of [1, 'v1', list.versions[1].rev, list.versions[1].short]) {
      const r = (await render(spec)).data
      assert.doesNotMatch(r.html, /Version two|Not versioned yet/, String(spec))
      assert.equal(r.version.number, 1, String(spec))
      assert.equal(r.version.rev, list.versions[1].rev)
    }
    const latest = (await render('latest')).data
    assert.match(latest.html, /Version two/)
    assert.equal(latest.version.number, 2)
    assert.equal((await render(7)).status, 404)
    assert.equal((await render(0)).status, 404)
    assert.equal((await render('HEAD~1')).status, 400)
    assert.equal((await render({ n: 1 })).status, 400)
    const vlist = (await api('/v1/versions?template=general/welcome')).data
    assert.deepEqual(vlist.versions.map(v => [v.number, v.message]), [[2, 'Second'], [1, 'Initial version']])
    await dave.post(`/apps/${app.id}/services`, { name: 'Main', host: 'smtp.versioned.test', from: 'V <no-reply@versioned.test>' })
    const sent = await api('/v1/send', { template: 'general/welcome', lang: 'en', version: 'v1', to: 'x@example.com' })
    assert.equal(sent.status, 202, JSON.stringify(sent.data))
    assert.equal(sent.data.version.number, 1)
    assert.equal((await api(`/v1/messages/${sent.data.id}`)).data.version.rev, list.versions[1].rev)
    // members list and read versions; non-members get no application
    await dave.post(`/apps/${app.id}/invitations`, { email: 'erin@example.com', role: 'member' })
    const erin = client(svc)
    await erin.login('erin@example.com')
    await erin.post(`/apps/${app.id}/activate`)
    assert.equal((await erin.get('/api/versions?id=general/welcome')).data.versions.length, 2)
    const frank = client(svc)
    await frank.login('frank@example.com')
    assert.equal((await frank.get('/api/versions?id=general/welcome')).status, 409)
    // shareable preview URL of the app's template (members only)
    const pv = await erin.get('/preview/general/welcome?lang=en&version=v1')
    assert.equal(pv.status, 200)
    assert.match(String(pv.data), /<base href="\.\.\/\.\.\/">/)
    assert.equal((await client(svc).get('/preview/general/welcome')).status, 401)

    // db storage: versions are rows, numbered per document
    const s = await startService({ storage: { driver: 'db' } }, pgUrl)
    try {
      const c = client(s)
      await c.login('frank@example.com')
      await c.post('/apps', { name: 'Db Versions' })
      list = (await c.get('/api/versions?id=general/welcome')).data
      assert.equal(list.backend, 'db')
      assert.deepEqual(list.versions, [])
      assert.equal(list.dirty, true) // never versioned
      const v1 = (await c.post('/api/versions', { id: 'general/welcome', message: 'First' })).data
      assert.deepEqual([v1.number, v1.short, v1.message, v1.email], [1, 'v1', 'First', 'frank@example.com'])
      assert.equal((await c.post('/api/versions', { id: 'general/welcome' })).status, 409)
      const t = (await c.get('/api/template?id=general/welcome')).data
      await c.put('/api/template', { ...t, mjml: t.mjml.replace("$t('body')", 'Edited') })
      assert.equal((await c.get('/api/versions?id=general/welcome')).data.dirty, true)
      const v2db = (await c.post('/api/versions', { id: 'general/welcome', message: '' })).data
      assert.deepEqual([v2db.number, v2db.message], [2, 'Update general/welcome'])
      list = (await c.get('/api/versions?id=general/welcome')).data
      assert.deepEqual(list.versions.map(v => v.number), [2, 1])
      assert.equal(list.dirty, false)
      const r1 = (await c.get(`/api/version?id=general/welcome&rev=${v1.id}`)).data
      assert.match(r1.mjml, /\$t\('body'\)/)
      assert.equal(r1.number, 1)
      assert.equal((await c.get('/api/version?id=general/welcome&rev=nope')).status, 400)
      assert.equal((await c.post('/api/versions/init', {})).status, 400)
      // pinned version with db storage
      const app2 = (await c.get('/apps')).data[0]
      const { key: k2 } = (await c.post(`/apps/${app2.id}/keys`, { name: 'b' })).data
      const r2 = (v) => fetch(`${s.baseUrl}/v1/render`, { method: 'POST', headers: { Authorization: `Bearer ${k2}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ template: 'general/welcome', version: v }) }).then(r => r.json())
      assert.doesNotMatch((await r2('v1')).html, /Edited/)
      assert.match((await r2(2)).html, /Edited/)
      assert.deepEqual((await r2(v1.id)).version, { number: 1, rev: v1.id, short: 'v1' })
    } finally {
      await s.close()
    }
  })

  test(`service (${driver}): db storage driver keeps the projects in the database`, async () => {
    const s = await startService({ storage: { driver: 'db' } }, pgUrl)
    try {
      const c = client(s)
      await c.login('carol@example.com')
      const app = (await c.post('/apps', { name: 'Db App' })).data
      assert.equal(app.storage, 'db')
      const tpl = (await c.get('/api/template?id=general/welcome')).data
      assert.equal((await c.put('/api/template', { ...tpl, mjml: tpl.mjml.replace('$t(\'body\')', 'Stored in the DB') })).status, 200)
      const row = await s.service.repo.db.get('SELECT content FROM files WHERE app_id = ? AND path = ?', app.id, 'templates/general/welcome/welcome.mjml')
      assert.match(Buffer.from(row.content).toString(), /Stored in the DB/)
      // a new instance (empty cache) materializes the project from the database
      fs.rmSync(s.config.storage.cacheDir, { recursive: true, force: true })
      s.service.workspaces.invalidate(app.id)
      const s2service = await createService(s.config, { log: null })
      const ws = await s2service.workspaces.get(app.id)
      assert.match(fs.readFileSync(path.join(ws.project.templatesDir, 'general/welcome/welcome.mjml'), 'utf8'), /Stored in the DB/)
      await s2service.close()

      if (driver === 'postgres') {
        // two live instances (each with its own cache): what one saves, the other serves
        const serviceB = await createService({ ...s.config, storage: { ...s.config.storage, cacheDir: `${s.config.storage.cacheDir}-b` } }, { log: null })
        const wsB = await serviceB.workspaces.get(app.id)
        const fileB = path.join(wsB.project.templatesDir, 'general/welcome/welcome.mjml')
        assert.equal((await c.put('/api/template', { ...tpl, mjml: tpl.mjml.replace('$t(\'body\')', 'Second edit') })).status, 200)
        await serviceB.workspaces.get(app.id)
        assert.match(fs.readFileSync(fileB, 'utf8'), /Second edit/)
        // B writes (as its editor API would) → A serves it
        fs.writeFileSync(fileB, fs.readFileSync(fileB, 'utf8').replace('Second edit', 'Edited on B'))
        await serviceB.storage.sync(wsB.app)
        assert.match((await c.get('/api/template?id=general/welcome')).data.mjml, /Edited on B/)
        // SMTP changed on A is used by B's editor (test sends)
        await c.post(`/apps/${app.id}/services`, { name: 'Main', host: 'smtp.b.test', from: 'X <x@b.test>' })
        assert.equal((await serviceB.workspaces.get(app.id)).project.smtp.host, 'smtp.b.test')
        await serviceB.close()
      }
    } finally {
      await s.close()
    }
  })
})

after(async () => { setPdfSandbox(false); await closePdfBrowser() })

for (const [driver, pgUrl] of DRIVERS) test(`service (${driver}): setup mode — token, a code sent through the SMTP, then the owner and the system SMTP`, async () => {
  const svc = await startService({ owner: null }, pgUrl)
  try {
    const token = svc.service.setupToken
    assert.ok(token && token.length > 30, 'a setup token is issued')
    const c = client(svc)
    const raw = (u) => fetch(svc.baseUrl + u, { redirect: 'manual' })

    // everything waits for the setup, except /healthz, the setup page and the send API
    assert.deepEqual((await c.get('/healthz')).data, { ok: true, setup: true })
    const session = await c.get('/auth/session')
    assert.equal(session.status, 503)
    assert.equal(session.data.setup, true)
    assert.equal((await raw('/')).headers.get('location'), '/setup/')
    assert.equal((await raw('/history/')).status, 302)
    const page = await raw('/setup/')
    assert.equal(page.status, 200)
    assert.match(await page.text(), /Set up templaitor/)
    assert.deepEqual((await c.get('/setup/status')).data, { setup: true, appName: 'templaitor', smtpFromConfig: false })
    assert.equal((await c.post('/auth/code', { email: 'x@example.com' })).status, 503)
    // an upgraded installation (applications and API keys, no owner yet) keeps sending
    const app = await svc.service.repo.createApp({ name: 'Legacy', slug: 'legacy' })
    const key = 'tpl_legacy00_' + 'k'.repeat(32)
    await svc.service.repo.createApiKey({ appId: app.id, name: 'old', prefix: 'legacy00', keyHash: hashToken(SECRET, key), createdBy: null })
    const v1 = await c.get('/v1/messages/nope', { Authorization: `Bearer ${key}` })
    assert.equal(v1.status, 404, 'the send API answers (here: no such message), not 503')

    const smtp = { host: 'smtp.example.com', port: 587, security: 'starttls', user: 'mailer', password: 'pw-123', from: 'templaitor <no-reply@example.com>' }
    // wrong token · invalid data · an SMTP that cannot send
    assert.equal((await c.post('/setup/start', { token: 'nope', email: 'boss@example.com', smtp })).status, 403)
    assert.equal((await c.post('/setup/start', { token, email: 'not-an-email', smtp })).status, 400)
    assert.equal((await c.post('/setup/start', { token, email: 'boss@example.com', smtp: { ...smtp, from: '' } })).status, 400)
    const down = await c.post('/setup/start', { token, email: 'boss@example.com', smtp: { ...smtp, host: 'down.example.com' } })
    assert.equal(down.status, 400)
    assert.match(down.data.error, /could not be sent with this SMTP: connect ECONNREFUSED/)
    assert.equal(await svc.service.repo.owner(), null)

    // a restart issues a new token: the previous one stops working
    const restarted = await createService(svc.config, { log: null, mailTransportFactory: () => ({ sendMail: async () => ({}) }) })
    const token2 = restarted.setupToken
    await restarted.close()
    assert.notEqual(token2, token)
    assert.equal((await c.post('/setup/start', { token, email: 'boss@example.com', smtp })).status, 403)

    // the code goes to the owner through the SMTP being set up
    const started = await c.post('/setup/start', { token: token2, email: 'Boss@Example.com', smtp })
    assert.equal(started.status, 200, JSON.stringify(started.data))
    assert.equal(started.data.email, 'boss@example.com')
    const mail = svc.mails.findLast(m => m.to === 'boss@example.com')
    assert.equal(mail.smtp.host, 'smtp.example.com')
    assert.equal(mail.smtp.pass, 'pw-123')
    assert.equal(mail.smtp.requireTLS, true)
    assert.equal(mail.from, 'templaitor <no-reply@example.com>')
    const code = mail.subject.match(/\b(\d{6})\b/)[1]
    assert.equal(await svc.service.repo.setting('smtp'), null, 'nothing is stored before the code is verified')

    // the code needs the token too; wrong codes count
    assert.equal((await c.post('/setup/verify', { token: 'nope', code })).status, 403)
    assert.equal((await c.post('/setup/verify', { token: token2, code: '000000x' })).status, 400)
    const done = await c.post('/setup/verify', { token: token2, code })
    assert.equal(done.status, 200, JSON.stringify(done.data))

    // the owner is signed in; the SMTP is the system SMTP (password encrypted at rest)
    const s = (await c.get('/auth/session')).data
    assert.equal(s.user.email, 'boss@example.com')
    // password managers list a passkey with the service and the email
    const passkey = await c.post('/auth/passkeys/register/options', {})
    assert.equal(passkey.status, 200, JSON.stringify(passkey.data))
    assert.equal(passkey.data.options.user.name, 'templaitor:boss@example.com')
    // asked for, because the checks of the response require it
    assert.equal(passkey.data.options.authenticatorSelection.userVerification, 'required')
    assert.equal((await c.post('/auth/passkeys/login/options')).data.options.userVerification, 'required')
    assert.equal((await svc.service.repo.owner()).email, 'boss@example.com')
    const stored = await svc.service.repo.setting('smtp')
    assert.equal(stored.host, 'smtp.example.com')
    assert.notEqual(stored.passEnc, 'pw-123')
    assert.equal(decrypt(SECRET, stored.passEnc), 'pw-123')
    assert.equal((await svc.service.systemSmtp()).host, 'smtp.example.com')
    const other = client(svc)
    await other.post('/auth/code', { email: 'boss@example.com' })
    assert.equal(svc.mails.findLast(m => /sign-in code/.test(m.subject)).smtp.host, 'smtp.example.com', 'sign-in codes use the stored SMTP')

    // setup is over
    assert.deepEqual((await c.get('/healthz')).data, { ok: true })
    assert.deepEqual((await c.get('/setup/status')).data, { setup: false })
    assert.equal((await raw('/setup/')).headers.get('location'), '/')
    assert.equal((await c.post('/setup/start', { token: token2, email: 'eve@example.com', smtp })).status, 409)
    assert.equal((await c.post('/setup/verify', { token: token2, code })).status, 409)
    // a restart with an owner issues no token
    const again = await createService(svc.config, { log: null })
    assert.equal(again.setupToken, null)
    await again.close()

    // the old /orgs paths are deprecated aliases of /apps
    const old = await c.get('/orgs')
    assert.equal(old.status, 200)
    assert.ok(Array.isArray(old.data))
    assert.equal(old.headers.get('deprecation'), 'true')
  } finally {
    await svc.close()
  }
})

test('service: setup with the system SMTP from the configuration asks for no SMTP', async () => {
  const svc = await startService({ owner: null, smtp: { host: 'config-smtp.example.com', port: 25, from: 'ops <ops@example.com>' } })
  try {
    const c = client(svc)
    assert.equal((await c.get('/setup/status')).data.smtpFromConfig, true)
    assert.equal((await c.post('/setup/start', { token: svc.service.setupToken, email: 'ops@example.com' })).status, 200)
    const mail = svc.mails.findLast(m => m.to === 'ops@example.com')
    assert.equal(mail.smtp.host, 'config-smtp.example.com')
    const code = mail.subject.match(/\b(\d{6})\b/)[1]
    assert.equal((await c.post('/setup/verify', { token: svc.service.setupToken, code })).status, 200)
    assert.equal(await svc.service.repo.setting('smtp'), null, 'the configured SMTP is not copied into the database')
  } finally {
    await svc.close()
  }
})

test('service: `owner` in the configuration skips setup; an existing database is migrated (organizations → applications)', async () => {
  // a database created before the rename: organizations, a member, a key
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-svc-old-'))
  const { DatabaseSync } = await import('node:sqlite')
  const old = new DatabaseSync(path.join(dataDir, 'templaitor.db'))
  old.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)')
  for (const [i, m] of MIGRATIONS.slice(0, 3).entries()) {
    old.exec(m({ bigint: 'INTEGER', blob: 'BLOB' }))
    old.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(i + 1, Date.now())
  }
  old.prepare("INSERT INTO users (id, email, name, created_at) VALUES ('u1', 'ada@example.com', 'Ada', 1)").run()
  old.prepare("INSERT INTO orgs (id, slug, name, created_at) VALUES ('o1', 'acme', 'Acme', 1)").run()
  old.prepare("INSERT INTO users (id, email, name, created_at) VALUES ('u2', 'bob@example.com', 'Bob', 1)").run()
  old.prepare("INSERT INTO memberships (org_id, user_id, role, created_at) VALUES ('o1', 'u1', 'owner', 1)").run()
  old.prepare("INSERT INTO memberships (org_id, user_id, role, created_at) VALUES ('o1', 'u2', 'viewer', 1)").run()
  old.prepare("INSERT INTO invitations (id, org_id, email, role, invited_by, created_at) VALUES ('i1', 'o1', 'cy@example.com', 'editor', 'u1', 1)").run()
  old.prepare("INSERT INTO invitations (id, org_id, email, role, invited_by, created_at) VALUES ('i2', 'o1', 'di@example.com', 'admin', 'u1', 1)").run()
  old.close()

  const config = loadServiceConfig({ cwd: dataDir, env: { TEMPLAITOR_OWNER: 'Ada@Example.com' }, overrides: { secret: SECRET, dataDir } })
  const service = await createService(config, { log: null })
  try {
    assert.equal(service.setupToken, null)
    assert.equal((await service.repo.owner()).id, 'u1', 'the existing user with that email becomes the owner')
    const apps = await service.repo.appsOfUser('u1')
    assert.deepEqual(apps.map(a => [a.slug, a.role]), [['acme', 'admin']])
    // roles: owner, admin → admin; editor, viewer → member
    assert.deepEqual((await service.repo.members('o1')).map(m => [m.email, m.role]), [['ada@example.com', 'admin'], ['bob@example.com', 'member']])
    assert.deepEqual((await service.repo.invitations('o1')).map(i => [i.email, i.role]), [['cy@example.com', 'member'], ['di@example.com', 'admin']])
    assert.deepEqual((await service.repo.appsOfUser('u2')).map(a => a.role), ['member'])
    // foreign keys follow the renamed table: deleting the application removes its memberships
    await service.repo.deleteApp('o1')
    assert.equal(await service.repo.membership('o1', 'u1'), null)
  } finally {
    await service.close()
  }
})

test('service: `templaitor owner --email` hands the ownership over from the server', async () => {
  const { setOwner } = await import('../src/service/serve.js')
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-svc-owner-'))
  const env = { TEMPLAITOR_SECRET: SECRET, TEMPLAITOR_DATA_DIR: dataDir }
  let service = await createService(loadServiceConfig({ cwd: dataDir, env }), { log: null })
  assert.ok(service.setupToken, 'no owner yet: setup mode')
  await service.close()
  // claims an instance in setup mode, then recovers it for someone else
  assert.deepEqual(await setOwner({ cwd: dataDir, env, email: 'Root@Example.com' }), { email: 'root@example.com', previous: null })
  assert.deepEqual(await setOwner({ cwd: dataDir, env, email: 'ops@example.com' }), { email: 'ops@example.com', previous: 'root@example.com' })
  await assert.rejects(setOwner({ cwd: dataDir, env, email: 'not an email' }), /Usage/)
  service = await createService(loadServiceConfig({ cwd: dataDir, env }), { log: null })
  try {
    assert.equal(service.setupToken, null)
    assert.equal((await service.repo.owner()).email, 'ops@example.com')
  } finally {
    await service.close()
  }
})

test('service: project mode serves one deployed project (read-only, env API keys, admins, snapshot versions)', { timeout: 60000 }, async () => {
  const { execFileSync } = await import('node:child_process')
  const { exportVersions } = await import('../src/engine/snapshot.js')
  const { loadProject } = await import('../src/engine/project.js')
  // the "repository": its root project with two commits, exported and deployed without .git
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-deploy-'))
  const root = path.resolve(import.meta.dirname, '..')
  fs.copyFileSync(path.join(root, 'templaitor.config.yml'), path.join(repoDir, 'templaitor.config.yml'))
  fs.cpSync(path.join(root, 'templates'), path.join(repoDir, 'templates'), { recursive: true })
  const git = (...a) => execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...a], { cwd: repoDir, stdio: 'pipe' })
  git('init', '-q'); git('add', '.'); git('commit', '-q', '-m', 'first')
  const tplFile = path.join(repoDir, 'templates/customers/email-verification/email-verification.yml')
  const before = fs.readFileSync(tplFile, 'utf8')
  const subject = before.match(/^ {2}en: "?(.+?)"?$/m)?.[1]
  fs.writeFileSync(tplFile, before.replace(subject, 'Deployed subject'))
  git('commit', '-q', '-am', 'second')
  await exportVersions(loadProject(repoDir))
  fs.rmSync(path.join(repoDir, '.git'), { recursive: true, force: true })

  const KEY = 'deploy-key-0123456789abcdef'
  const s = await startService({ project: repoDir, apiKeys: [KEY], admins: ['ops@example.com'], smtp: { host: 'smtp.deploy.test', from: 'Deploy <no-reply@deploy.test>' } })
  try {
    assert.equal(s.config.signup, 'invite')
    const api = (url, body, key = KEY) => fetch(s.baseUrl + url, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    }).then(async r => ({ status: r.status, data: await r.json() }))
    assert.deepEqual((await api('/v1/templates')).data.map(t => t.id), ['customers/email-verification', 'documents/invoice', 'orders/order-confirmation'])
    assert.equal((await api('/v1/templates', undefined, 'wrong-key-0123456789abcdef')).status, 401)
    const data = { first_name: 'Ada', verification_token: 'tok-123', app_url: 'https://x.test', assets_url: 'https://x.test/static', year: 2026 }
    assert.equal((await api('/v1/render', { template: 'customers/email-verification', lang: 'en', data })).data.subject, 'Deployed subject')
    const v1 = (await api('/v1/render', { template: 'customers/email-verification', lang: 'en', data, version: 'v1' })).data
    assert.notEqual(v1.subject, 'Deployed subject')
    assert.equal(v1.version.number, 1)
    const versions = (await api('/v1/versions?template=customers/email-verification')).data.versions
    assert.deepEqual(versions.map(v => v.message), ['second', 'first'])
    // the deployment's SMTP is for sign-in codes: the project sends with it only when that is allowed
    assert.equal((await api('/v1/send', { template: 'customers/email-verification', lang: 'en', data, to: 'ada@example.com' })).status, 409)
    s.config.smtpApps = true
    const sent = await api('/v1/send', { template: 'customers/email-verification', lang: 'en', data, to: 'ada@example.com', version: 2 })
    assert.equal(sent.status, 202, JSON.stringify(sent.data))
    await s.service.sender.tick()
    assert.equal(s.sent.at(-1).subject, 'Deployed subject')
    assert.equal(s.sent.at(-1).from, 'Deploy <no-reply@deploy.test>')

    // the admin signs in: read-only editor of the project, no new applications
    const ops = client(s)
    await ops.login('ops@example.com')
    const session = (await ops.get('/auth/session')).data
    assert.equal(session.activeApp.slug, 'project')
    assert.equal(session.activeApp.role, 'admin')
    assert.equal(session.activeApp.readOnly, true)
    const tpl = (await ops.get('/api/template?id=customers/email-verification')).data
    assert.equal((await ops.put('/api/template', tpl)).status, 403)
    assert.equal((await ops.post('/api/preview', { ...tpl, lang: 'en', mode: 'preview' })).status, 200)
    assert.equal((await ops.get('/api/versions?id=customers/email-verification')).data.backend, 'snapshot')
    assert.equal((await ops.post('/apps', { name: 'Other' })).status, 403)
    // signup is by invitation
    await client(s).post('/auth/code', { email: 'stranger@example.com' })
    assert.equal(s.service.mailer.outbox.some(m => m.to === 'stranger@example.com'), false) // no code is sent
  } finally {
    await s.close()
  }
})

test('service: SSRF guard and secret encryption', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '100.64.0.1']) assert.ok(isPrivateAddress(ip), ip)
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip)
  await assert.rejects(safeFetch('http://127.0.0.1:1/x'), /blocked private address/)
  await assert.rejects(safeFetch('http://localhost:1/x'), /blocked private address/)
  await assert.rejects(safeFetch('file:///etc/passwd'), /Protocol not allowed/)
  const enc = encrypt(SECRET, 'pässword')
  assert.notEqual(enc, 'pässword')
  assert.equal(decrypt(SECRET, enc), 'pässword')
  assert.throws(() => decrypt('another-secret-0123456789-0123456789-xx', enc))
})
