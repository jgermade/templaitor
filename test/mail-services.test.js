// Email services: an application's own, the shared ones, and the system SMTP only when the owner allows it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createService } from '../src/service/app.js'
import { loadServiceConfig } from '../src/service/config.js'
import { encrypt } from '../src/service/crypto.js'
import { MIGRATIONS, migrate } from '../src/service/db/migrations.js'
import { openDatabase } from '../src/service/db/index.js'
import { createRepo } from '../src/service/repo.js'

const SECRET = 'test-secret-0123456789-0123456789-abcdef'

async function start(t, overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-services-'))
  const server = http.createServer()
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const config = loadServiceConfig({ cwd: dataDir, env: {}, overrides: { secret: SECRET, dataDir, baseUrl, owner: 'owner@example.com', ...overrides } })
  const sent = []
  const tests = []
  const service = await createService(config, {
    log: null,
    transportFactory: (smtp) => ({ sendMail: async (msg) => { sent.push({ ...msg, via: smtp }); return { messageId: `<${sent.length}@test>` } } }),
    mailTransportFactory: (smtp) => ({
      sendMail: async (msg) => {
        if (smtp?.host === 'down.example.com') throw new Error('connect ECONNREFUSED')
        tests.push({ ...msg, via: smtp })
      },
    }),
  })
  server.on('request', service.handler)
  t.after(async () => { await service.close(); await new Promise(r => server.close(r)); fs.rmSync(dataDir, { recursive: true, force: true }) })
  const login = async (email) => {
    let cookie = ''
    const call = async (method, url, body, headers = {}) => {
      const res = await fetch(baseUrl + url, { method, headers: { Origin: baseUrl, Cookie: cookie, 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) })
      const set = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
      if (set) cookie = set
      return { status: res.status, data: await res.json() }
    }
    await call('POST', '/auth/code', { email })
    const code = service.mailer.outbox.at(-1).text.match(/\b(\d{6})\b/)[1]
    assert.equal((await call('POST', '/auth/code/verify', { email, code })).status, 200)
    return call
  }
  return { service, sent, tests, login }
}

const smtp = (name, host, more = {}) => ({ name, host, from: `${name} <no-reply@${host}>`, ...more })

test('email services: own and shared lists, and the system SMTP only when the owner allows it', async (t) => {
  const { service, sent, tests, login } = await start(t, { smtp: { host: 'login.test', from: 'Login <no-reply@login.test>' } })
  const owner = await login('owner@example.com')
  await owner('PATCH', '/instance', { appCreation: 'anyone' })
  const ada = await login('ada@example.com')
  const app = (await ada('POST', '/apps', { name: 'Acme' })).data
  const base = `/apps/${app.id}`
  const { key } = (await ada('POST', `${base}/keys`, { name: 'k' })).data
  const send = async (more = {}) => {
    const r = await ada('POST', '/v1/send', { to: 'x@example.com', subject: 'Hi', html: '<p>x</p>', ...more }, { Authorization: `Bearer ${key}`, Cookie: '' })
    await service.sender.tick()
    return r
  }

  // the login SMTP is not used, and it cannot be chosen
  assert.equal((await send()).status, 409)
  assert.deepEqual((await ada('GET', `${base}/services`)).data, { current: null, system: { allowed: false, from: null }, services: [] })
  assert.equal((await ada('PUT', `${base}/service`, { id: null })).status, 403)
  // only the owner allows it
  assert.equal((await ada('PATCH', '/instance', { systemSmtpApps: true })).status, 403)
  assert.equal((await owner('PATCH', '/instance', { systemSmtpApps: 'yes' })).status, 400)
  assert.equal((await owner('PATCH', '/instance', { systemSmtpApps: true })).data.systemSmtpApps, true)
  assert.equal((await owner('GET', '/instance/smtp')).data.apps, true)
  assert.equal((await send()).status, 202)
  assert.equal(sent.at(-1).via.host, 'login.test')
  await owner('PATCH', '/instance', { systemSmtpApps: false })
  assert.equal((await send()).status, 409)

  // the first service is used at once; the second one, when a request names it or it is chosen
  assert.equal((await ada('POST', `${base}/services`, { name: 'No sender', host: 'a.test' })).status, 400)
  assert.equal((await ada('POST', `${base}/services`, smtp('', 'a.test'))).status, 400)
  const main = (await ada('POST', `${base}/services`, smtp('Main', 'main.test', { user: 'u', password: 'pw' }))).data
  const news = (await ada('POST', `${base}/services`, smtp('News', 'news.test'))).data
  assert.equal((await ada('POST', `${base}/services`, smtp('main', 'c.test'))).status, 409)
  assert.equal((await ada('GET', `${base}/services`)).data.current, main.id)
  const first = await send()
  assert.equal(sent.at(-1).via.host, 'main.test')
  assert.equal(sent.at(-1).via.pass, 'pw')
  assert.equal((await ada('GET', `${base}/messages/${first.data.id}`)).data.service, 'Main')
  await send({ service: 'news' })
  assert.equal(sent.at(-1).via.host, 'news.test')
  assert.equal(sent.at(-1).from, 'News <no-reply@news.test>')
  assert.equal((await send({ service: 'news', from: 'x@main.test' })).status, 400, 'the sender belongs to the service')
  const unknown = await send({ service: 'nope' })
  assert.equal(unknown.status, 400)
  assert.match(unknown.data.error, /Main, News/)
  await ada('PUT', `${base}/service`, { id: news.id })
  await send()
  assert.equal(sent.at(-1).via.host, 'news.test')

  // the password stays when it is not sent, but never goes to another host
  const edited = await ada('PUT', `${base}/services/${main.id}`, smtp('Main 2', 'main.test', { user: 'u' }))
  assert.equal(edited.data.hasPassword, true)
  assert.equal((await ada('PUT', `${base}/services/${main.id}`, smtp('Main', 'evil.test', { user: 'u' }))).status, 400)

  // shared services: the owner's list; the admins of applications use them without seeing the credentials
  assert.equal((await ada('GET', '/instance/services')).status, 403)
  assert.equal((await ada('POST', '/instance/services', smtp('X', 'x.test'))).status, 403)
  const shared = (await owner('POST', '/instance/services', smtp('Company', 'company.test', { user: 'secret-user', password: 'pw' }))).data
  const seen = (await ada('GET', `${base}/services`)).data.services.find(s => s.id === shared.id)
  assert.deepEqual(seen, { id: shared.id, name: 'Company', shared: true, host: 'company.test', from: 'Company <no-reply@company.test>' })
  assert.equal((await ada('PUT', `${base}/services/${shared.id}`, smtp('Mine', 'mine.test'))).status, 404)
  assert.equal((await ada('DELETE', `${base}/services/${shared.id}`)).status, 404)
  assert.equal((await ada('PUT', `${base}/service`, { id: shared.id })).data.current, shared.id)
  assert.equal((await owner('GET', '/instance/services')).data[0].apps, 1)
  await send()
  assert.equal(sent.at(-1).via.host, 'company.test')

  // another application's services are out of reach
  const bob = await login('bob@example.com')
  const other = (await bob('POST', '/apps', { name: 'Other' })).data
  assert.equal((await bob('PUT', `/apps/${other.id}/service`, { id: news.id })).status, 404)
  assert.equal((await bob('POST', `/apps/${other.id}/services/${news.id}/test`, {})).status, 404)

  // tests answer with what the server said
  assert.deepEqual((await ada('POST', `${base}/services/${shared.id}/test`, {})).data, { ok: true, to: 'ada@example.com', via: 'company.test' })
  assert.equal(tests.at(-1).from, 'Company <no-reply@company.test>')
  const down = (await owner('POST', '/instance/services', smtp('Down', 'down.example.com'))).data
  assert.equal((await owner('POST', `/instance/services/${down.id}/test`, {})).status, 502)

  // deleted: whoever used it is left without a service, never with the login SMTP
  await owner('DELETE', `/instance/services/${shared.id}`)
  assert.equal((await ada('GET', `${base}/services`)).data.current, null)
  assert.equal((await send()).status, 409)
})

test('email services: the configuration can settle whether applications use the system SMTP', async (t) => {
  const load = (env, smtp) => loadServiceConfig({ cwd: os.tmpdir(), env: { TEMPLAITOR_SECRET: SECRET, ...env }, overrides: { smtp } }).smtpApps
  assert.equal(load({}), null)
  assert.equal(load({ TEMPLAITOR_SMTP_APPS: '' }), null)
  assert.equal(load({ TEMPLAITOR_SMTP_APPS: 'true' }), true)
  assert.equal(load({}, { host: 'x.test', apps: false }), false)

  const { login } = await start(t, { smtp: { host: 'login.test', from: 'a@login.test', apps: false } })
  const owner = await login('owner@example.com')
  assert.equal((await owner('GET', '/instance/smtp')).data.appsFromConfig, true)
  assert.equal((await owner('PATCH', '/instance', { systemSmtpApps: true })).status, 409)
})

test('email services: the SMTP that an application had becomes its service', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-services-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const db = await openDatabase({ driver: 'sqlite', file: path.join(dir, 'x.db') })
  t.after(() => db.close())
  // back to the schema before email services
  const index = MIGRATIONS.findIndex(m => m({ bigint: 'INTEGER', blob: 'BLOB' }).includes('CREATE TABLE mail_services'))
  await db.exec('DROP TABLE mail_services; ALTER TABLE apps DROP COLUMN mail_service; ALTER TABLE messages DROP COLUMN service')
  await db.run('DELETE FROM schema_migrations WHERE version > ?', index)
  const old = { host: 'old.test', port: 465, secure: true, user: 'u', passEnc: encrypt(SECRET, 'pw'), from: 'Old <a@old.test>' }
  await db.run('INSERT INTO apps (id, slug, name, created_at, smtp) VALUES (?, ?, ?, ?, ?)', 'a1', 'one', 'One', 1, JSON.stringify(old))
  await db.run('INSERT INTO apps (id, slug, name, created_at) VALUES (?, ?, ?, ?)', 'a2', 'two', 'Two', 1)
  await migrate(db, { bigint: 'INTEGER', blob: 'BLOB' })

  const repo = createRepo(db)
  const { createMailServices, mailServiceView } = await import('../src/service/mail-services.js')
  const services = createMailServices({ config: { secret: SECRET, rpId: 'x.test', smtpApps: null }, repo, systemSmtp: async () => ({ host: 'login.test' }) })
  const smtpOf = await services.smtpOf(await repo.appById('a1'))
  assert.deepEqual([smtpOf.host, smtpOf.port, smtpOf.secure, smtpOf.pass, smtpOf.from], ['old.test', 465, true, 'pw', 'Old <a@old.test>'])
  assert.equal(mailServiceView((await repo.mailServices('a1'))[0]).security, 'tls')
  assert.equal(await services.smtpOf(await repo.appById('a2')), null)
})
