// Bounces: the recipients a message did not reach, and the addresses that get no more emails because of it.
//
// They come from three places:
//   - the SMTP server, which refuses a recipient while the message is sent (sender.js);
//   - the bounce mailbox of the application (IMAP): the delivery status notifications (RFC 3464) that mail
//     servers send to the envelope sender when the message fails later. Works with any provider;
//   - POST /v1/bounces: a provider's webhook, or a mail server that pipes the notification.
//
// Anyone can send an email that looks like a bounce. It only counts when it quotes the id of a message of the
// application (random, in a header only its recipients see) and names one of its recipients.
import PostalMime from 'postal-mime'
import { httpError } from './http.js'
import { decrypt, encrypt } from './crypto.js'
import { SECURITY } from './setup.js'

const MAX_BOUNCE_BYTES = 1024 * 1024
/** How far back the first check of a mailbox reads */
const FIRST_CHECK_MS = 7 * 86400e3
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

/** `Ada <Ada@Example.com>` → `ada@example.com` */
export const bareAddress = (a) => (String(a ?? '').match(/<([^<>]+)>\s*$/)?.[1] ?? String(a ?? '')).trim().toLowerCase()

/** The enhanced status code (RFC 3463) in an SMTP answer: `550 5.1.1 User unknown` → `5.1.1` */
export const enhancedStatus = (text) => String(text ?? '').match(/(?:^|[^\d.])([245]\.\d{1,3}\.\d{1,3})(?![\d.])/)?.[1] ?? null

/**
 * Whether the status says that the address itself does not work: no such mailbox or domain, bad syntax, moved
 * without a new address, disabled. A full mailbox or a spam rejection says nothing about the next message.
 */
export const isDeadAddress = (status) => /^5\.(1\.(1|2|3|6|10)|2\.1)$/.test(String(status ?? ''))

/** Header fields of a block (`Name: value`, folded lines joined) → { name: value } with lower-case names */
function fields(block) {
  const out = {}
  for (const line of block.replace(/\r\n/g, '\n').replace(/\n[ \t]+/g, ' ').split('\n')) {
    const m = line.match(/^([!-9;-~]+):\s*(.*)$/)
    if (m) out[m[1].toLowerCase()] ??= m[2].trim()
  }
  return out
}
/** `rfc822; ada@example.com` → `ada@example.com` */
const typed = (v) => bareAddress(String(v ?? '').replace(/^[^;]*;/, ''))

/**
 * A delivery status notification (raw email) → { messageId, smtpMessageId, recipients: [{ addresses, status,
 * reason }] } with the recipients that failed, or null when it is something else.
 */
export async function parseBounce(raw) {
  let mail
  try {
    mail = await PostalMime.parse(raw, { forceRfc822Attachments: true, attachmentEncoding: 'utf8' })
  } catch { return null }
  const part = (...types) => mail.attachments.find(a => types.includes(a.mimeType))?.content
  const report = part('message/delivery-status', 'message/global-delivery-status')
  if (!report) return null
  // the first block is about the message, each of the others about a recipient
  const recipients = String(report).replace(/\r\n/g, '\n').trim().split(/\n[ \t]*\n/).map(fields)
    .filter(f => (f['final-recipient'] || f['original-recipient']) && f.action?.toLowerCase() === 'failed')
    .map((f) => {
      const reason = String(f['diagnostic-code'] ?? '').replace(/^[^;]*;\s*/, '')
      const status = f.status?.match(/^[245]\.\d{1,3}\.\d{1,3}/)?.[0] ?? null
      return {
        addresses: [...new Set([typed(f['original-recipient']), typed(f['final-recipient'])].filter(Boolean))],
        // servers often give a generic status (5.0.0) and the precise one in the answer they quote
        status: (!status || /\.0\.0$/.test(status) ? enhancedStatus(reason) : null) ?? status,
        reason: reason.slice(0, 500),
      }
    })
  const original = String(part('message/rfc822', 'message/global', 'text/rfc822-headers', 'message/global-headers') ?? '')
  const headers = fields(original.replace(/\r\n/g, '\n').split(/\n\n/)[0])
  return { messageId: headers['x-templaitor-message-id'] ?? null, smtpMessageId: headers['message-id'] ?? null, recipients }
}

/** Settings of the bounce mailbox from a form → what is stored (password encrypted); {} turns it off */
export function parseBounceForm(secret, b = {}, prev = {}) {
  const host = String(b.host || '').trim()
  const address = String(b.address || '').trim()
  if (address && !EMAIL_RE.test(address)) throw httpError(400, 'Enter the bounce address (e.g. bounces@example.com)')
  if (!host) return address ? { address } : {}
  if (!/^[a-z0-9.-]+$/i.test(host)) throw httpError(400, 'Invalid IMAP host')
  const security = SECURITY.includes(b.security) ? b.security : 'tls'
  const port = Number(b.port || (security === 'tls' ? 993 : 143))
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw httpError(400, 'Invalid IMAP port')
  const user = String(b.user || '').trim()
  if (!user) throw httpError(400, 'Enter the user of the bounce mailbox')
  // the stored password is only for the server and user it was entered for
  const same = prev.host === host && prev.user === user
  const passEnc = b.password ? encrypt(secret, String(b.password)) : same ? prev.passEnc || '' : ''
  if (!passEnc) throw httpError(400, 'Enter the password of the bounce mailbox')
  return { address, host, port, security, user, passEnc, mailbox: String(b.mailbox || '').trim().slice(0, 200) || 'INBOX' }
}

export function createBounces({ config, repo, imapFactory, log = console.log }) {
  let timer = null
  let running = null
  let stopped = false
  const checking = new Map() // app id → check in progress

  /**
   * Records that `address` did not get `message`: once per recipient. A dead address is suppressed: the
   * application sends it nothing else until an admin allows it again. → whether it was new
   */
  async function record(message, { address, status = null, reason = '', source }) {
    const added = await repo.addBounce({ appId: message.app_id, messageId: message.id, address, status, reason: String(reason ?? '').slice(0, 500), source })
    if (!added) return false
    if (isDeadAddress(status)) await repo.suppress({ appId: message.app_id, address, status, reason: String(reason ?? '').slice(0, 500), messageId: message.id })
    log?.(`✉ ${message.id} bounced (${status ?? 'no status'}, ${source})`)
    return true
  }

  /** A bounce reported from outside: → the addresses recorded (none when it is not about a message of the app) */
  async function report(app, { messageId, smtpMessageId, recipients }, source) {
    const message = (messageId && await repo.message(app.id, String(messageId))) ||
      (smtpMessageId && await repo.messageBySmtpId(app.id, String(smtpMessageId))) || null
    if (!message) return { message: null, recorded: [] }
    const sentTo = new Set([message.recipients.to, message.recipients.cc, message.recipients.bcc].flat().filter(Boolean).map(bareAddress))
    const recorded = []
    for (const r of recipients) {
      // a forwarded message names the final address: with one recipient there is no doubt whose it was
      const address = r.addresses.find(a => sentTo.has(a)) ?? (sentTo.size === 1 ? [...sentTo][0] : null)
      if (!address) continue
      // …but then the dead address is the one it was forwarded to
      const status = !r.addresses.includes(address) && isDeadAddress(r.status) ? '5.0.0' : r.status
      if (await record(message, { address, status, reason: r.reason, source })) recorded.push(address)
    }
    if (recorded.length) await repo.markBounced(message.id)
    return { message, recorded }
  }

  async function imapFor(s) {
    const options = {
      host: s.host, port: s.port, secure: s.security === 'tls', ...(s.security === 'tls' ? {} : { doSTARTTLS: s.security === 'starttls' }),
      auth: { user: s.user, pass: decrypt(config.secret, s.passEnc) },
      logger: false, connectionTimeout: 20e3, greetingTimeout: 15e3, socketTimeout: 60e3,
    }
    if (imapFactory) return imapFactory(options)
    const { ImapFlow } = await import('imapflow')
    return new ImapFlow(options)
  }

  /**
   * Reads the new messages of an application's bounce mailbox. It is opened read-only (nothing is marked as
   * read, moved or deleted) and only the delivery reports are downloaded, so it can be a shared one.
   */
  async function readMailbox(app) {
    const s = app.bounces
    const prev = app.bounceState
    const client = await imapFor(s)
    client.on?.('error', () => {}) // (the pending command rejects as well)
    let found = 0
    let recorded = 0
    let lastUid
    let uidValidity
    try {
      await client.connect()
      const box = await client.mailboxOpen(s.mailbox, { readOnly: true })
      uidValidity = String(box.uidValidity)
      // UIDs are only comparable while the mailbox keeps its UIDVALIDITY
      const known = prev.uidValidity === uidValidity && prev.lastUid != null
      lastUid = known ? prev.lastUid : Math.max(0, Number(box.uidNext) - 1)
      const uids = box.exists ? await client.search(known ? { uid: `${prev.lastUid + 1}:*` } : { since: new Date(Date.now() - FIRST_CHECK_MS) }, { uid: true }) || [] : []
      // (`n:*` always includes the last message, even when its UID is lower than n)
      const fresh = uids.filter(u => !known || u > prev.lastUid)
      if (fresh.length) {
        const reports = []
        for await (const m of client.fetch(fresh.join(','), { uid: true, bodyStructure: true, size: true }, { uid: true })) {
          if (m.uid > lastUid) lastUid = m.uid
          if (m.bodyStructure?.type === 'multipart/report' && m.size <= MAX_BOUNCE_BYTES) reports.push(m.uid)
        }
        for (const uid of reports) {
          const m = await client.fetchOne(String(uid), { source: true }, { uid: true })
          const bounce = m && await parseBounce(m.source)
          if (!bounce?.recipients.length) continue
          found++
          recorded += (await report(app, bounce, 'mailbox')).recorded.length
        }
      }
    } finally {
      await client.logout().catch(() => client.close?.())
    }
    return { state: { uidValidity, lastUid, checkedAt: Date.now(), error: null }, found, recorded }
  }

  /** Checks an application's mailbox now → { ok, error, found, recorded } (never throws) */
  function check(app) {
    if (!checking.has(app.id)) {
      checking.set(app.id, (async () => {
        try {
          const { state, found, recorded } = await readMailbox(app)
          await repo.setBounceState(app.id, state, app.bounces)
          return { ok: true, error: null, found, recorded }
        } catch (err) {
          const error = String(err.authenticationFailed ? 'The server refused the user or the password' : err.responseText || err.message || err).slice(0, 300)
          await repo.setBounceState(app.id, { ...app.bounceState, checkedAt: Date.now(), error }, app.bounces)
          log?.(`bounce mailbox of ${app.slug}: ${error}`)
          return { ok: false, error, found: 0, recorded: 0 }
        }
      })().finally(() => checking.delete(app.id)))
    }
    return checking.get(app.id)
  }

  function tick() {
    if (stopped) return Promise.resolve()
    running ??= (async () => {
      for (const app of await repo.appsWithBounceMailbox()) {
        if (stopped) break
        await check(app)
      }
    })().finally(() => { running = null })
    return running
  }

  return {
    record,
    report,
    check,
    tick,
    start(intervalMs = config.send.bounceCheckMinutes * 60e3) {
      stopped = false
      if (!(intervalMs > 0)) return
      timer = setInterval(() => { tick().catch(e => log?.(e)) }, intervalMs)
      timer.unref?.()
      tick().catch(e => log?.(e))
    },
    async stop() {
      stopped = true
      clearInterval(timer)
      await running
      await Promise.all(checking.values())
    },
  }
}

export const bounceView = (b) => ({ address: b.address, status: b.status, reason: b.reason, at: b.created_at })
export const suppressionView = (s) => ({ address: s.address, status: s.status, reason: s.reason, messageId: s.message_id, createdAt: s.created_at })
