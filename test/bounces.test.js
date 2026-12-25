// Bounces: delivery status notifications, refused recipients, the bounce mailbox (IMAP), suppressed addresses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { loadServiceConfig } from '../src/service/config.js'
import { createService } from '../src/service/app.js'
import { enhancedStatus, isDeadAddress, parseBounce, parseBounceForm } from '../src/service/bounces.js'

const SECRET = 'test-secret-0123456789-0123456789-abcdef'
// a notification written by Postfix for a message of templaitor (one recipient of two does not exist)
const POSTFIX = fs.readFileSync(path.join(import.meta.dirname, 'fixtures/bounce-postfix.eml'), 'utf8')

/** A notification as other servers write it */
const dsn = ({ messageId, recipients, headersOnly = false }) => [
  'From: postmaster@mx.example.net', 'To: bounces@example.test', 'Subject: Delivery Status Notification (Failure)', 'MIME-Version: 1.0',
  'Content-Type: multipart/report; report-type=delivery-status; boundary="b1"', '',
  '--b1', 'Content-Type: text/plain', '', 'Sorry.', '',
  '--b1', 'Content-Type: message/delivery-status', '', 'Reporting-MTA: dns; mx.example.net', '',
  ...recipients.flatMap(r => [...Object.entries(r).map(([k, v]) => `${k}: ${v}`), '']),
  '--b1', `Content-Type: ${headersOnly ? 'text/rfc822-headers' : 'message/rfc822'}`, '',
  'Message-ID: <original@example.test>', ...(messageId ? [`X-Templaitor-Message-Id: ${messageId}`] : []), 'Subject: Hi', '', ...(headersOnly ? [] : ['Body', '']),
  '--b1--', ''].join('\r\n')

test('bounces: reads the notifications of mail servers', async () => {
  assert.deepEqual(await parseBounce(POSTFIX.replace('{{messageId}}', 'm-1')), {
    messageId: 'm-1', smtpMessageId: '<original@example.test>',
    recipients: [{ addresses: ['ghost@example.test'], status: '5.1.1', reason: 'unknown user: "ghost"' }],
  })
  const b = await parseBounce(dsn({ messageId: 'm-2', headersOnly: true, recipients: [
    // a generic status: the precise one is in the quoted answer (folded line)
    { 'Final-Recipient': 'rfc822; Ada@Example.com', Action: 'failed', Status: '5.0.0', 'Diagnostic-Code': 'smtp; 550-5.1.1 The email account\r\n that you tried to reach does not exist' },
    { 'Final-Recipient': 'rfc822;bob@example.com', Action: 'delayed', Status: '4.4.1' },
    { 'Final-Recipient': 'rfc822;new@example.org', 'Original-Recipient': 'rfc822;<carol@example.com>', Action: 'Failed', Status: '5.2.2 (mailbox full)' },
  ] }))
  assert.equal(b.messageId, 'm-2')
  assert.deepEqual(b.recipients.map(r => [r.addresses, r.status]), [[['ada@example.com'], '5.1.1'], [['carol@example.com', 'new@example.org'], '5.2.2']], 'a delay is not a bounce')
  assert.match(b.recipients[0].reason, /account that you tried/)
  assert.equal(await parseBounce('Subject: Out of office\r\n\r\nI am away'), null)

  assert.equal(enhancedStatus('550 5.1.1 <x@y.com>: unknown'), '5.1.1')
  assert.equal(enhancedStatus('connect to 15.1.1.20 failed'), null, 'not part of an IP address')
  for (const s of ['5.1.1', '5.1.2', '5.1.10', '5.2.1']) assert.ok(isDeadAddress(s), s)
  for (const s of ['5.2.2', '5.7.1', '4.1.1', '5.0.0', '5.1.0', '5.1.12', null]) assert.ok(!isDeadAddress(s), String(s))
})

test('bounces: settings of the mailbox', () => {
  const form = { host: 'imap.example.com', user: 'bounces', password: 'pw' }
  const s = parseBounceForm(SECRET, form)
  assert.deepEqual({ ...s, passEnc: '' }, { address: '', host: 'imap.example.com', port: 993, security: 'tls', user: 'bounces', passEnc: '', mailbox: 'INBOX' })
  assert.equal(parseBounceForm(SECRET, { ...form, password: undefined, port: 1 }, s).passEnc, s.passEnc)
  // the stored password is never sent to another server
  assert.throws(() => parseBounceForm(SECRET, { ...form, password: undefined, host: 'evil.example.com' }, s), /password/)
  assert.throws(() => parseBounceForm(SECRET, { ...form, address: 'nope' }), /bounce address/)
  assert.deepEqual(parseBounceForm(SECRET, {}), {})
})

/** A mailbox with the part of ImapFlow that the service uses */
function fakeMailbox() {
  const box = { uidValidity: 1n, messages: [], downloaded: [], connections: [], fail: null }
  box.add = (source, type = 'multipart/report') => box.messages.push({ uid: (box.messages.at(-1)?.uid ?? 0) + 1, source, size: source.length, bodyStructure: { type } })
  box.factory = (options) => {
    box.connections.push(options)
    return {
      connect: async () => { if (box.fail) throw box.fail },
      mailboxOpen: async (name, { readOnly }) => { assert.equal(readOnly, true); return { uidValidity: box.uidValidity, uidNext: (box.messages.at(-1)?.uid ?? 0) + 1, exists: box.messages.length } },
      search: async ({ uid }) => {
        if (!uid) return box.messages.map(m => m.uid)
        const from = Number(uid.split(':')[0])
        // `n:*` includes the last message even when it is older than n
        return box.messages.filter((m, i) => m.uid >= from || i === box.messages.length - 1).map(m => m.uid)
      },
      async * fetch(uids) { for (const m of box.messages) if (uids.split(',').includes(String(m.uid))) yield { uid: m.uid, size: m.size, bodyStructure: m.bodyStructure } },
      fetchOne: async (uid) => { box.downloaded.push(Number(uid)); return { source: Buffer.from(box.messages.find(m => m.uid === Number(uid)).source) } },
      logout: async () => {},
    }
  }
  return box
}

const PG_URL = process.env.TEMPLAITOR_TEST_POSTGRES_URL
for (const driver of ['sqlite', ...(PG_URL ? ['postgres'] : [])]) test(`bounces (${driver}): messages, blocked addresses and API`, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-bounces-'))
  let database = {}
  if (driver === 'postgres') {
    const { default: pg } = await import('pg')
    const name = `tpl_bounces_${Date.now().toString(36)}`
    const admin = async (sql) => { const c = new pg.Client({ connectionString: PG_URL }); await c.connect(); await c.query(sql); await c.end() }
    await admin(`CREATE DATABASE ${name}`)
    t.after(() => admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`))
    database = { driver, url: Object.assign(new URL(PG_URL), { pathname: `/${name}` }).href }
  }
  const server = http.createServer()
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const config = loadServiceConfig({ cwd: dataDir, env: {}, overrides: { secret: SECRET, dataDir, baseUrl, owner: 'owner@example.com', database } })
  const sent = []
  let respond = () => ({ messageId: `<${sent.length}@test>` })
  const box = fakeMailbox()
  const service = await createService(config, { log: null, transportFactory: () => ({ sendMail: async (msg) => { sent.push(msg); return respond() } }), mailTransportFactory: () => ({ sendMail: async () => ({}) }), imapFactory: box.factory })
  server.on('request', service.handler)
  t.after(async () => { await service.close(); await new Promise(r => server.close(r)); fs.rmSync(dataDir, { recursive: true, force: true }) })

  // signed in as the owner, through the emailed code
  let cookie = ''
  const call = async (method, url, body, headers = {}) => {
    const res = await fetch(baseUrl + url, { method, headers: { Origin: baseUrl, Cookie: cookie, 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) })
    const set = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
    if (set) cookie = set
    return { status: res.status, data: await res.json() }
  }
  await call('POST', '/auth/code', { email: 'owner@example.com' })
  const code = service.mailer.outbox.at(-1).text.match(/\b(\d{6})\b/)[1]
  assert.equal((await call('POST', '/auth/code/verify', { email: 'owner@example.com', code })).status, 200)
  const app = (await call('POST', '/apps', { name: 'Acme' })).data
  const base = `/apps/${app.id}`
  await call('POST', `${base}/services`, { name: 'Main', host: 'smtp.example.test', from: 'Acme <no-reply@example.test>' })
  const { key } = (await call('POST', `${base}/keys`, { name: 'k' })).data
  const api = (method, url, body) => call(method, url, body, { Authorization: `Bearer ${key}`, Cookie: '' })
  const send = async (to, more = {}) => { const r = await api('POST', '/v1/send', { to, subject: 'Hi', html: '<p>x</p>', ...more }); await service.sender.tick(); return r }
  const message = async (id) => (await api('GET', `/v1/messages/${id}`)).data

  // no bounce address: nodemailer takes the envelope from the message
  const plain = await send('ada@example.com')
  assert.equal(sent.at(-1).envelope, undefined)
  assert.deepEqual((await message(plain.data.id)).bounces, [])

  // the mailbox
  assert.equal((await call('POST', `${base}/bounces/check`)).status, 409)
  let s = (await call('PUT', `${base}/bounces`, { address: 'bounces@example.test', host: 'imap.example.test', user: 'bounces', password: 'pw' })).data
  assert.deepEqual([s.port, s.security, s.hasPassword, s.passEnc], [993, 'tls', true, undefined])
  const one = await send(['Real <real@example.test>', 'Ghost <Ghost@example.test>'], { bcc: 'hidden@example.test' })
  assert.deepEqual(sent.at(-1).envelope, { from: 'bounces@example.test', to: ['Real <real@example.test>', 'Ghost <Ghost@example.test>', 'hidden@example.test'] })
  box.add('Subject: a personal email\r\n\r\nHello', 'text/plain')
  box.add(POSTFIX.replace('{{messageId}}', one.data.id))
  // forged or foreign ones: an unknown message, and an address the message was not sent to
  box.add(dsn({ messageId: '00000000-0000-0000-0000-000000000000', recipients: [{ 'Final-Recipient': 'rfc822;real@example.test', Action: 'failed', Status: '5.1.1' }] }))
  box.add(dsn({ messageId: one.data.id, recipients: [{ 'Final-Recipient': 'rfc822;victim@example.com', Action: 'failed', Status: '5.1.1' }] }))
  let r = (await call('POST', `${base}/bounces/check`)).data
  assert.deepEqual([r.ok, r.found, r.recorded], [true, 3, 1])
  assert.deepEqual(box.downloaded, [2, 3, 4], 'only the reports are downloaded')
  assert.equal(box.connections.at(-1).auth.pass, 'pw')
  let m = await message(one.data.id)
  assert.equal(m.status, 'bounced')
  assert.deepEqual(m.bounces.map(b => [b.address, b.status, b.reason]), [['ghost@example.test', '5.1.1', 'unknown user: "ghost"']])

  // the next check goes on from there; another UIDVALIDITY starts again, and nothing counts twice
  r = (await call('POST', `${base}/bounces/check`)).data
  assert.deepEqual([r.found, r.recorded, box.downloaded.length], [0, 0, 3])
  box.uidValidity = 2n
  r = (await call('POST', `${base}/bounces/check`)).data
  assert.deepEqual([r.found, r.recorded], [3, 0])

  // the address is left out from now on, whatever its case; alone it is an error
  const two = await send(['real@example.test', 'GHOST@example.test'])
  assert.deepEqual(two.data.to, ['real@example.test'])
  assert.match(two.data.warnings[0], /Not sent to ghost@example\.test: it bounced before \(5\.1\.1/)
  const alone = await send('ghost@example.test')
  assert.equal(alone.status, 422)
  assert.match(alone.data.error, /ghost@example\.test bounced before/)
  assert.equal(alone.data.details.length, 1)
  assert.deepEqual((await api('GET', '/v1/suppressions')).data.map(x => [x.address, x.messageId]), [['ghost@example.test', one.data.id]])
  assert.deepEqual((await call('GET', `${base}/suppressions?q=gho_t`)).data, [], '_ is not a wildcard')
  // allowed again
  assert.equal((await call('DELETE', `${base}/suppressions/${encodeURIComponent('Ghost@example.test')}`)).status, 200)
  assert.equal((await call('DELETE', `${base}/suppressions/ghost%40example.test`)).status, 404)
  assert.equal((await send('ghost@example.test')).status, 202)

  // recipients refused while sending: some (the message left for the others)…
  const refuse = (recipient, response) => Object.assign(new Error('Recipient command failed'), { recipient, response, responseCode: Number(response.slice(0, 3)) })
  respond = () => ({ messageId: '<partial@test>', rejectedErrors: [refuse('no@example.com', '550 5.1.1 No such user'), refuse('full@example.com', '452 4.2.2 Mailbox full')] })
  const partial = await send(['real@example.test', 'no@example.com', 'full@example.com'])
  m = await message(partial.data.id)
  assert.equal(m.status, 'bounced')
  assert.deepEqual(m.bounces.map(b => [b.address, b.status]), [['full@example.com', '4.2.2'], ['no@example.com', '5.1.1']])
  assert.deepEqual((await api('GET', '/v1/suppressions')).data.map(x => x.address), ['no@example.com'], 'a full mailbox may work tomorrow')
  // …or all of them
  respond = () => { throw Object.assign(refuse('gone@example.com', '550 5.2.1 Disabled'), { code: 'EENVELOPE', rejectedErrors: [refuse('gone@example.com', '550 5.2.1 Disabled')] }) }
  const none = await send('gone@example.com')
  m = await message(none.data.id)
  assert.deepEqual([m.status, m.attempts, m.bounces[0].status], ['failed', 1, '5.2.1'])
  respond = () => ({ messageId: '<w@test>' })

  // reported by a webhook, by the SMTP id; and piped by a mail server
  const hook = await send('hook@example.com')
  assert.equal((await api('POST', '/v1/bounces', { smtpMessageId: '<w@test>', recipient: 'hook@example.com', status: 'oops' })).status, 400)
  assert.equal((await api('POST', '/v1/bounces', { messageId: 'x', recipient: 'hook@example.com' })).status, 404)
  assert.deepEqual((await api('POST', '/v1/bounces', { smtpMessageId: '<w@test>', recipient: 'Hook@example.com', status: '5.7.1', reason: 'spam' })).data, { messageId: hook.data.id, recorded: ['hook@example.com'] })
  assert.deepEqual((await message(hook.data.id)).bounces.map(b => b.reason), ['spam'])
  const piped = await send('forward@example.com')
  // it was forwarded: the bounce is of this recipient, but the address that does not exist is another one
  const raw = dsn({ messageId: piped.data.id, recipients: [{ 'Final-Recipient': 'rfc822;old@example.org', Action: 'failed', Status: '5.1.1' }] })
  assert.deepEqual((await api('POST', '/v1/bounces', { raw })).data.recorded, ['forward@example.com'])
  assert.equal((await api('POST', '/v1/bounces', { raw: 'hello' })).status, 400)
  assert.ok(!(await api('GET', '/v1/suppressions')).data.some(x => ['forward@example.com', 'hook@example.com'].includes(x.address)))
  assert.equal((await fetch(`${baseUrl}/v1/bounces`, { method: 'POST', body: '{}' })).status, 401)

  // history and dashboard
  assert.equal((await call('GET', `${base}/messages?status=bounced`)).data.length, 4)
  assert.equal((await call('GET', `${base}/stats`)).data.totals.bounced, 4)

  // the mailbox does not answer: said in the settings, and it does not lose its place
  const before = (await service.repo.appById(app.id)).bounceState
  box.fail = Object.assign(new Error('Command failed'), { authenticationFailed: true })
  r = (await call('POST', `${base}/bounces/check`)).data
  assert.equal(r.ok, false)
  assert.match((await call('GET', `${base}/bounces`)).data.error, /refused the user or the password/)
  assert.equal((await service.repo.appById(app.id)).bounceState.lastUid, before.lastUid)
  box.fail = null
  await service.bounces.tick()
  assert.equal((await call('GET', `${base}/bounces`)).data.error, null)
})
