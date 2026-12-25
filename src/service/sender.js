// Sending service: builds messages (hosted template + data, or raw HTML), queues them in the database
// and delivers them with each application's email service, with retries.
import crypto from 'node:crypto'
import { convert as htmlToText } from 'html-to-text'
import { renderMessage, renderAttachments } from '../engine/message.js'
import { checkNesting } from '../engine/nesting.js'
import { httpError } from './http.js'
import { safeFetch } from './netguard.js'
import { bareAddress, enhancedStatus } from './bounces.js'

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
const MAX_RECIPIENTS = 50
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
const BACKOFF = [30e3, 2 * 60e3, 10 * 60e3, 30 * 60e3, 2 * 3600e3, 6 * 3600e3]

export const NO_SERVICE = 'The application has no email service: choose or add one (Admin → Email services)'

export function createSender({ config, repo, workspaces, mailServices, bounces, transportFactory, log = console.log }) {
  const transports = new Map()
  let timer = null
  let running = null // promise of the drain in progress
  let stopped = false

  async function transportFor(smtp) {
    const key = `${smtp.id}:${crypto.createHash('sha1').update(JSON.stringify(smtp)).digest('hex')}`
    if (!transports.has(key)) {
      // the service changed: its open connections are closed
      for (const [k, t] of transports) if (k.startsWith(`${smtp.id}:`)) { transports.delete(k); t.close?.() }
      if (transportFactory) transports.set(key, transportFactory(smtp))
      else {
        const { default: nodemailer } = await import('nodemailer')
        transports.set(key, nodemailer.createTransport({
          host: smtp.host, port: smtp.port, secure: !!smtp.secure, requireTLS: !!smtp.requireTLS, ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
          pool: true, maxConnections: 3,
        }))
      }
    }
    return transports.get(key)
  }

  /** Builds { kind, template, locale, recipients, subject, html, text, attachments… } from an API request */
  async function build(app, body) {
    const recipients = parseRecipients(body)
    const smtp = await serviceFor(app, body.service)
    const from = fromAddress(smtp, body.from)
    const headers = { replyTo: body.replyTo ? list(body.replyTo, 'replyTo')[0] : undefined }
    if (body.template) {
      const ws = await workspaces.get(app.id)
      const data = body.data && typeof body.data === 'object' ? body.data : {}
      const r = await renderMessage(ws.project, body.template, { lang: body.lang, data, version: body.version })
      return {
        service: body.service ? smtp.id : null,
        kind: 'hosted', template: r.template, version: r.version, locale: r.locale, recipients, from, headers,
        subject: r.subject, html: r.html, text: r.text,
        // attachments are rendered by the worker from this snapshot (PDF rendering is slow)
        attachments: r.snapshot ? { snapshot: r.snapshot, data, names: r.attachments.map(a => a.filename) } : null,
        warnings: r.warnings,
      }
    }
    if (typeof body.html !== 'string' || !body.html.trim()) throw httpError(400, 'Send `template` (hosted) or `html` (raw)')
    if (typeof body.subject !== 'string' || !body.subject.trim()) throw httpError(400, '`subject` is required')
    const attachments = (Array.isArray(body.attachments) ? body.attachments : []).map((a, i) => {
      if (!a || typeof a !== 'object' || !a.filename) throw httpError(400, `attachments[${i}]: \`filename\` is required`)
      if (a.url) {
        if (!/^https?:\/\//i.test(a.url)) throw httpError(400, `attachments[${i}]: invalid url`)
        return { filename: String(a.filename), url: a.url, contentType: a.contentType }
      }
      if (typeof a.content !== 'string') throw httpError(400, `attachments[${i}]: send \`content\` (base64) or \`url\``)
      if (a.content.length > MAX_ATTACHMENT_BYTES * 1.4) throw httpError(413, `attachments[${i}] is larger than 20 MB`)
      return { filename: String(a.filename), content: a.content, contentType: a.contentType }
    })
    const text = typeof body.text === 'string' ? body.text : plainText(body.html)
    return {
      service: body.service ? smtp.id : null,
      kind: 'raw', template: null, version: null, locale: body.lang || null, recipients, from, headers,
      subject: body.subject.trim(), html: body.html, text,
      attachments: attachments.length ? { list: attachments } : null,
      warnings: [],
    }
  }

  /** Takes the addresses that bounced before out of `recipients` → warnings; an error when nobody is left in `to` */
  async function skipSuppressed(app, recipients) {
    const all = [...new Set(Object.values(recipients).flat().map(bareAddress))]
    const dead = new Map((await repo.suppressed(app.id, all)).map(s => [s.address, s]))
    if (!dead.size) return []
    for (const k of Object.keys(recipients)) recipients[k] = recipients[k].filter(a => !dead.has(bareAddress(a)))
    const messages = [...dead.values()].map(s => `Not sent to ${s.address}: it bounced before (${[s.status, s.reason].filter(Boolean).join(' · ')})`)
    if (!recipients.to.length) {
      throw httpError(422, `No recipient left: ${[...dead.keys()].join(', ')} bounced before. An admin can allow the address again (Admin → Bounces)`, { details: messages })
    }
    return messages
  }

  /** The service of a request (`service`: id or name) or the application's (null when it has none) */
  async function serviceFor(app, wanted) {
    const smtp = await mailServices.smtpOf(app, wanted ? String(wanted) : null)
    if (wanted && !smtp) {
      const names = (await mailServices.available(app)).map(s => s.name)
      throw httpError(400, `Unknown email service ${wanted} (${names.length ? names.join(', ') : 'the application has none'})`)
    }
    return smtp
  }

  function fromAddress(smtp, requested) {
    const base = smtp?.from || `no-reply@${config.rpId}`
    if (!requested) return base
    const domain = (s) => String(s).match(/@([^>\s]+)>?\s*$/)?.[1]?.toLowerCase()
    if (domain(requested) !== domain(base)) throw httpError(400, `\`from\` must use the domain of the email service (${domain(base)})`)
    return requested
  }

  async function renderAttachmentsOf(app, payload) {
    if (!payload.attachments) return []
    if (payload.attachments.snapshot) {
      const ws = await workspaces.get(app.id)
      return renderAttachments(ws.project, payload.attachments.snapshot, payload.attachments.data)
    }
    const out = []
    for (const a of payload.attachments.list) {
      if (a.url) {
        const res = await safeFetch(a.url, { maxBytes: MAX_ATTACHMENT_BYTES })
        if (!res.ok) throw Object.assign(new Error(`Attachment ${a.filename}: ${a.url} answered HTTP ${res.status}`), { retry: res.status >= 500 })
        out.push({ filename: a.filename, content: Buffer.from(await res.arrayBuffer()), contentType: a.contentType || res.headers.get('content-type')?.split(';')[0] })
      } else {
        out.push({ filename: a.filename, content: Buffer.from(a.content, 'base64'), contentType: a.contentType })
      }
    }
    return out
  }

  async function deliver(m) {
    const app = await repo.appById(m.app_id)
    const smtp = app && await mailServices.smtpOf(app, m.payload.service)
    if (!smtp) throw Object.assign(new Error('The application has no email service, or it was deleted'), { permanent: true })
    const p = m.payload
    const attachments = await renderAttachmentsOf(app, p)
    const transport = await transportFor(smtp)
    // bounces go to the envelope sender: the application's bounce address, or else its From
    const everyone = [m.recipients.to, m.recipients.cc, m.recipients.bcc].flat().filter(Boolean)
    const info = await transport.sendMail({
      ...(app.bounces?.address ? { envelope: { from: app.bounces.address, to: everyone } } : {}),
      from: p.from, to: m.recipients.to, cc: m.recipients.cc, bcc: m.recipients.bcc, replyTo: p.headers?.replyTo,
      subject: m.subject, html: p.html, text: p.text, attachments,
      headers: { 'X-Templaitor-Message-Id': m.id },
    })
    return { info, service: smtp.name }
  }

  /** Recipients the SMTP server refused (`rejectedErrors` of nodemailer: some of them, or all of them in an error) */
  async function recordRefused(m, result) {
    for (const e of result?.rejectedErrors ?? []) {
      const reason = String(e.response || e.message || '')
      await bounces.record(m, { address: bareAddress(e.recipient), status: enhancedStatus(reason), reason, source: 'smtp' })
    }
    return !!result?.rejectedErrors?.length
  }

  /** Processes due messages until the queue is empty (concurrent calls share the same drain) */
  function tick() {
    if (stopped) return Promise.resolve()
    if (!running) running = drain().finally(() => { running = null })
    return running
  }

  async function drain() {
    {
      for (let m = await repo.claimNext(); m && !stopped; m = await repo.claimNext()) {
        try {
          const { info, service } = await deliver(m)
          await repo.markSent(m.id, info.messageId || null, service)
          // it left for the others: never sent again because of the refused ones
          await recordRefused(m, info).then(any => any && repo.markBounced(m.id)).catch(e => log?.(e))
        } catch (err) {
          const permanent = err.permanent || (err.responseCode >= 500 && err.responseCode < 600) || err.code === 'EENVELOPE' || [400, 422].includes(err.status)
          const msg = String(err.response || err.message || err).slice(0, 500)
          if (permanent || m.attempts >= config.send.maxAttempts) {
            await repo.markFailed(m.id, msg)
            await recordRefused(m, err).catch(e => log?.(e))
          }
          else await repo.markRetry(m.id, msg, Date.now() + BACKOFF[Math.min(m.attempts - 1, BACKOFF.length - 1)])
          log?.(`✉ ${m.id} ${permanent ? 'failed' : `retry ${m.attempts}`}: ${msg}`)
        }
      }
    }
  }

  return {
    build,
    /** Validates, renders and queues a message → message row */
    async enqueue(app, body, { apiKeyId = null, apiClientId = null, userId = null, idempotencyKey = null } = {}) {
      if (idempotencyKey) {
        const prev = await repo.messageByIdempotencyKey(app.id, String(idempotencyKey).slice(0, 200))
        if (prev) return { message: prev, replayed: true }
      }
      if (!body.service && !await mailServices.smtpOf(app)) throw httpError(409, NO_SERVICE)
      if (await repo.countRecentSends(app.id, Date.now() - 60e3) >= config.send.rateLimitPerMinute) {
        throw httpError(429, `Rate limit: ${config.send.rateLimitPerMinute} messages per minute`)
      }
      const b = await build(app, body)
      const skipped = await skipSuppressed(app, b.recipients)
      const message = await repo.enqueue({
        appId: app.id, apiKeyId, apiClientId, userId, kind: b.kind, template: b.template, templateVersion: b.version, locale: b.locale, recipients: b.recipients,
        subject: b.subject, idempotencyKey: idempotencyKey ? String(idempotencyKey).slice(0, 200) : null,
        payload: { from: b.from, ...(b.service ? { service: b.service } : {}), headers: b.headers, html: b.html, text: b.text, attachments: b.attachments },
      })
      setImmediate(() => tick().catch(e => log?.(e)))
      return { message, warnings: [...skipped, ...b.warnings] }
    },
    tick,
    async start(intervalMs = 2000) {
      stopped = false
      await repo.requeueStuck(10 * 60e3)
      timer = setInterval(() => { tick().catch(e => log?.(e)) }, intervalMs)
      timer.unref?.()
    },
    /** Lets tick() drain again after stop() (without the interval) */
    resume() { stopped = false },
    async stop() {
      stopped = true
      clearInterval(timer)
      await running
      for (const t of transports.values()) t.close?.()
    },
  }
}

function plainText(html) {
  checkNesting(html)
  return htmlToText(html, { wordwrap: 80 })
}

/** Public view of a message (no payload), with its `bounces` when they are given */
export function messageView(m, bounces) {
  return {
    id: m.id, status: m.status, kind: m.kind, template: m.template, version: m.template_version ?? null, locale: m.locale, subject: m.subject,
    to: m.recipients.to, cc: m.recipients.cc, bcc: m.recipients.bcc, attempts: m.attempts,
    attachments: m.payload?.attachments?.names ?? m.payload?.attachments?.list?.map(a => a.filename) ?? [],
    sentBy: m.api_client_id ? { client: m.api_client_id } : m.api_key_id ? { key: m.api_key_id } : m.user_id ? { user: m.user_id } : null,
    ...(bounces ? { bounces } : {}),
    service: m.service ?? null, lastError: m.last_error, smtpMessageId: m.smtp_message_id, purged: !!m.payload?.purged,
    createdAt: m.created_at, sentAt: m.sent_at, nextAttemptAt: m.status === 'queued' ? m.next_attempt_at : null,
  }
}

function list(v, field) {
  const arr = (Array.isArray(v) ? v : String(v ?? '').split(',')).map(s => String(s).trim()).filter(Boolean)
  for (const a of arr) {
    const addr = a.match(/<([^>]+)>\s*$/)?.[1] ?? a
    if (!EMAIL_RE.test(addr)) throw httpError(400, `${field}: invalid address ${a}`)
  }
  return arr
}

function parseRecipients(body) {
  const r = { to: list(body.to, 'to'), cc: list(body.cc, 'cc'), bcc: list(body.bcc, 'bcc') }
  if (!r.to.length) throw httpError(400, '`to` is required')
  if (r.to.length + r.cc.length + r.bcc.length > MAX_RECIPIENTS) throw httpError(400, `At most ${MAX_RECIPIENTS} recipients per message`)
  return r
}
