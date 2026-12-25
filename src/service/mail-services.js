// Email services: the SMTP servers that applications send with. Each application has its own list, and the owner
// of the instance keeps another one shared with every application. An application sends with the service it chose
// (`apps.mail_service`), or with the one a request names.
//
// The system SMTP (sign-in codes, invitations) is not one of them: applications without a service only send with
// it when the owner allows it (instance setting `systemSmtpApps`, or `smtp.apps` in the configuration).
import { httpError } from './http.js'
import { parseSmtpForm, storedSmtp } from './setup.js'

const NAME_MAX = 60

export function createMailServices({ config, repo, systemSmtp }) {
  /** May applications send with the system SMTP? The configuration decides, or else the owner (default: no) */
  const systemAllowed = async () => config.smtpApps ?? (await repo.setting('systemSmtpApps')) === true

  const toSmtp = (s) => ({
    ...storedSmtp(config.secret, s.smtp), id: s.id, name: s.name,
    from: s.smtp.from || `no-reply@${config.rpId}`, label: 'Send test', web: null,
  })
  /** Services an application can use: its own and the shared ones */
  const available = async (app) => [...await repo.mailServices(app.id), ...await repo.mailServices(null)]

  return {
    systemAllowed,
    available,
    toSmtp,

    /**
     * SMTP an application sends with: the service `wanted` (id or name; its own win over the shared ones), the one
     * it chose, or else the system SMTP when it is allowed → settings (password decrypted) or null
     */
    async smtpOf(app, wanted = null) {
      const id = wanted ?? app.mail_service
      if (id) {
        const all = await available(app)
        const s = all.find(x => x.id === id) ?? (wanted ? all.find(x => x.name.toLowerCase() === String(wanted).toLowerCase()) : null)
        return s ? toSmtp(s) : null
      }
      const smtp = await systemAllowed() ? await systemSmtp() : null
      return smtp ? { ...smtp, id: 'system', name: 'System SMTP', label: 'Send test', web: null } : null
    },

    /** Creates a service (`appId` null: shared), or changes `prev` (its password is kept when none is sent) */
    async save(appId, body, prev = null) {
      const name = String(body.name || '').trim().slice(0, NAME_MAX)
      if (!name) throw httpError(400, 'The email service needs a name')
      const same = (await repo.mailServices(appId)).find(s => s.name.toLowerCase() === name.toLowerCase())
      if (same && same.id !== prev?.id) throw httpError(409, `There is already a service called ${same.name}`)
      const smtp = parseSmtpForm(config.secret, body)
      if (prev && body.password == null) {
        // the stored password is only for the server it was entered for
        if (prev.smtp.passEnc && smtp.host !== prev.smtp.host) throw httpError(400, 'Enter the password again: the host changed')
        smtp.passEnc = prev.smtp.passEnc
      }
      if (!prev) return repo.createMailService({ appId, name, smtp })
      await repo.updateMailService(prev.id, { name, smtp })
      return repo.mailService(prev.id)
    },
  }
}

/** Public view of a service (never the password; `full`: for whoever can change it) */
export function mailServiceView(s, { full = true } = {}) {
  const { host = '', port = 587, user = '', from = '', passEnc } = s.smtp
  return {
    id: s.id, name: s.name, shared: !s.app_id, host, from,
    // the ones from before services had `security`: TLS from the start, or whatever the server offers
    ...(full ? { port, security: s.smtp.security ?? (s.smtp.secure ? 'tls' : 'none'), user, hasPassword: !!passEnc } : {}),
  }
}
