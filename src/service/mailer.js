// Service emails (sign-in codes, invitations, the setup code) sent with the system SMTP: the one in
// templaitor.server.yml / env, or else the one stored at setup (`systemSmtp()` gives the effective one).
// Without a system SMTP the email is printed to the console (development) and kept in `outbox`.
import crypto from 'node:crypto'

export function createMailer(config, { transportFactory, log = console.log, systemSmtp = async () => config.smtp } = {}) {
  const outbox = []
  const transports = new Map() // SMTP settings hash → transport

  async function transportFor(smtp) {
    const key = crypto.createHash('sha1').update(JSON.stringify(smtp ?? null)).digest('hex')
    if (!transports.has(key)) {
      if (transportFactory) transports.set(key, transportFactory(smtp))
      else {
        const { default: nodemailer } = await import('nodemailer')
        transports.set(key, nodemailer.createTransport({
          host: smtp.host, port: smtp.port, secure: !!smtp.secure, requireTLS: !!smtp.requireTLS,
          ...(smtp.user ? { auth: { user: smtp.user, pass: smtp.pass } } : {}),
        }))
      }
    }
    return transports.get(key)
  }

  /** Sends with the system SMTP, or with `smtp` when given (setup: it must work before it is stored) */
  async function send({ to, subject, text, html }, { smtp } = {}) {
    const via = smtp ?? await systemSmtp()
    if (!via && !transportFactory) {
      outbox.push({ to, subject, text, html, at: Date.now() })
      if (outbox.length > 50) outbox.shift()
      log?.(`\n✉ (no system SMTP configured) to: ${to}\n  ${subject}\n  ${text.replace(/\n/g, '\n  ')}\n`)
      return
    }
    const t = await transportFor(via)
    await t.sendMail({ from: via?.from || 'templaitor <no-reply@localhost>', to, subject, text, html })
    outbox.push({ to, subject, text, html, at: Date.now() })
    if (outbox.length > 50) outbox.shift()
  }

  return {
    outbox,
    send,
    sendCode: (to, code) => send({
      to,
      subject: `${code} is your ${config.appName} sign-in code`,
      text: `Your sign-in code is ${code}\n\nIt expires in 10 minutes. If you did not request it, ignore this email.\n\n${config.baseUrl}`,
      html: layout(config, `Your sign-in code`, `<p style="margin:0 0 16px">Your sign-in code is:</p>
        <p style="margin:0 0 16px;font-size:32px;font-weight:700;letter-spacing:6px;font-family:monospace">${code}</p>
        <p style="margin:0;color:#4b5563">It expires in 10 minutes. If you did not request it, ignore this email.</p>`),
    }),
    sendSetupCode: (to, code, smtp) => send({
      to,
      subject: `${code} is your ${config.appName} setup code`,
      text: `Your setup code is ${code}\n\nIt expires in 10 minutes. Enter it in the setup page to become the owner of ${config.baseUrl}.\n\nThis email also confirms that the SMTP settings work.`,
      html: layout(config, `Your setup code`, `<p style="margin:0 0 16px">Enter this code in the setup page to become the owner of <b>${esc(config.baseUrl)}</b>:</p>
        <p style="margin:0 0 16px;font-size:32px;font-weight:700;letter-spacing:6px;font-family:monospace">${code}</p>
        <p style="margin:0;color:#4b5563">It expires in 10 minutes. This email also confirms that the SMTP settings work.</p>`),
    }, { smtp }),
    sendInvitation: (to, { applicationName, inviter }) => send({
      to,
      subject: `${inviter} invited you to ${applicationName} on ${config.appName}`,
      text: `${inviter} invited you to the application "${applicationName}".\n\nSign in with this email address to join: ${config.baseUrl}`,
      html: layout(config, `Invitation to ${esc(applicationName)}`, `<p style="margin:0 0 16px">${esc(inviter)} invited you to the application <b>${esc(applicationName)}</b>.</p>
        <p style="margin:0"><a href="${config.baseUrl}" style="color:#4338ca">Sign in with this email address</a> to join.</p>`),
    }),
  }
}

function layout(config, title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body style="margin:0;padding:24px;background:#f4f4f5;font:16px/1.5 Helvetica,Arial,sans-serif;color:#111827">
<main style="max-width:520px;margin:0 auto;background:#fff;border-radius:8px;padding:24px">
<h1 style="margin:0 0 16px;font-size:20px">${title}</h1>${body}
</main></body></html>`
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
