// Setup mode: a service with no owner has to be claimed first.
//
// On start, a setup token is generated and printed (only whoever reads the server's output can claim the
// instance). The setup page sends the token, the owner's email and the SMTP settings to `start`, which sends
// a one-time code to that email *through that SMTP* (proving both); `verify` checks the code, creates the
// owner, stores the SMTP as the system SMTP (unless the configuration defines one) and signs the owner in.
//
// The token (hashed) and the draft live in `instance_settings`, so every instance of the service can answer
// `start` and `verify`. Each start of the service issues a new token; the last one printed is the valid one.
import { hashToken, randomToken, otpCode, safeEqual, encrypt, decrypt } from './crypto.js'
import { httpError, rateLimiter } from './http.js'
import { clientIp } from './auth.js'
import { normEmail } from './repo.js'

const TOKEN_TTL = 3600e3
const CODE_TTL = 10 * 60e3
const CODE_MAX_ATTEMPTS = 5
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const KEY = 'setup'
export const SECURITY = ['starttls', 'tls', 'none']

/** SMTP settings in the shape nodemailer and the mailer use, from the stored ones (password decrypted) */
export function storedSmtp(secret, s) {
  if (!s?.host) return null
  return {
    host: s.host, port: s.port, secure: s.security ? s.security === 'tls' : !!s.secure, requireTLS: s.security === 'starttls',
    user: s.user || '', pass: s.passEnc ? decrypt(secret, s.passEnc) : '', from: s.from || '',
  }
}

/** Validates SMTP settings from a form → what is stored (password encrypted) */
export function parseSmtpForm(secret, b = {}) {
  const host = String(b.host || '').trim()
  if (!host || !/^[a-z0-9.-]+$/i.test(host)) throw httpError(400, 'Enter the SMTP host (e.g. smtp.example.com)')
  const port = Number(b.port || 587)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw httpError(400, 'Invalid SMTP port')
  const security = SECURITY.includes(b.security) ? b.security : port === 465 ? 'tls' : 'starttls'
  const from = String(b.from || '').trim()
  if (!from || !/[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+/.test(from)) throw httpError(400, 'Enter the sender address (e.g. "templaitor <no-reply@example.com>")')
  return { host, port, security, user: String(b.user || '').trim(), passEnc: encrypt(secret, b.password || ''), from }
}

export function createSetup({ config, repo, mailer, auth, log = console.log }) {
  const limiter = rateLimiter({ max: 20, windowMs: 15 * 60e3 })
  let owned = false // cached once an owner exists (an owner is never removed, only replaced)

  async function needsSetup() {
    if (owned) return false
    owned = !!(await repo.owner())
    return !owned
  }

  async function state() {
    const s = await repo.setting(KEY)
    return s && s.expiresAt > Date.now() ? s : null
  }

  async function checkToken(req, token) {
    if (!limiter.allow(`setup:${clientIp(req)}`)) throw httpError(429, 'Too many attempts; try again later')
    if (!(await needsSetup())) throw httpError(409, 'This templaitor already has an owner')
    const s = await state()
    if (!s || !safeEqual(s.tokenHash, hashToken(config.secret, `setup:${String(token || '').trim()}`))) {
      throw httpError(403, 'Wrong or expired setup token: use the last one printed by the server (restart it for a new one)')
    }
    return s
  }

  return {
    needsSetup,

    /**
     * Called on start: with no owner, bootstraps the configured one (`owner` / TEMPLAITOR_OWNER) or issues a
     * setup token → the token (to print) or null
     */
    async init() {
      if (!(await needsSetup())) return null
      if (config.owner) {
        const user = await repo.userByEmail(config.owner) ?? await repo.createUser(config.owner, config.owner.split('@')[0])
        await repo.setOwner(user.id)
        owned = true
        log?.(`templaitor owner: ${config.owner} (from the configuration)`)
        return null
      }
      const token = randomToken(32)
      await repo.setSetting(KEY, { tokenHash: hashToken(config.secret, `setup:${token}`), expiresAt: Date.now() + TOKEN_TTL })
      return token
    },

    /** What the setup page needs to know */
    async status() {
      if (!(await needsSetup())) return { setup: false }
      // a system SMTP in the configuration is used as it is (the form does not ask for one); its settings
      // are not shown to whoever opens the page before the instance is claimed
      return { setup: true, appName: config.appName, smtpFromConfig: !!config.smtp }
    },

    /** Token + email + SMTP → a code sent to the email through that SMTP */
    async start(req, body = {}) {
      const s = await checkToken(req, body.token)
      const email = normEmail(body.email)
      if (!EMAIL_RE.test(email)) throw httpError(400, 'Enter a valid email address')
      const smtp = config.smtp ? null : parseSmtpForm(config.secret, body.smtp)
      const code = otpCode()
      try {
        await mailer.sendSetupCode(email, code, smtp ? storedSmtp(config.secret, smtp) : config.smtp)
      } catch (e) {
        throw httpError(400, `The code could not be sent with this SMTP: ${e.message}`)
      }
      await repo.setSetting(KEY, {
        ...s, email, smtp,
        codeHash: hashToken(config.secret, `setup-code:${email}:${code}`), codeExpiresAt: Date.now() + CODE_TTL, attempts: 0,
      })
      return { ok: true, email }
    },

    /** Token + code → the owner is created, the SMTP stored and the owner signed in */
    async verify(req, res, body = {}) {
      const s = await checkToken(req, body.token)
      if (!s.codeHash || s.codeExpiresAt <= Date.now() || s.attempts >= CODE_MAX_ATTEMPTS) {
        throw httpError(400, 'The code has expired; send a new one')
      }
      await repo.setSetting(KEY, { ...s, attempts: s.attempts + 1 })
      if (!safeEqual(s.codeHash, hashToken(config.secret, `setup-code:${s.email}:${String(body.code || '').trim()}`))) {
        throw httpError(400, s.attempts + 1 >= CODE_MAX_ATTEMPTS ? 'Wrong code; send a new one' : 'Wrong code')
      }
      const user = await repo.db.tx(async () => {
        const u = await repo.userByEmail(s.email) ?? await repo.createUser(s.email, s.email.split('@')[0])
        await repo.setOwner(u.id)
        if (s.smtp) await repo.setSetting('smtp', s.smtp)
        await repo.deleteSetting(KEY)
        return u
      })
      owned = true
      await repo.acceptInvitations(user)
      await auth.startSession(req, res, user)
      log?.(`templaitor owner: ${s.email} (setup completed)`)
      return { ok: true }
    },
  }
}
