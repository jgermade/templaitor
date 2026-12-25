// Data access for the hosted service. All SQL lives here (portable: `?` placeholders, TEXT ids,
// timestamps in ms) so each database adapter only has to provide get/all/run/exec/tx (async).
import { randomId, randomToken } from './crypto.js'

/** Roles inside an application (the instance owner is an implicit admin of every application) */
export const ROLES = ['member', 'admin']
export const roleAtLeast = (role, min) => ROLES.indexOf(role) >= ROLES.indexOf(min)

const now = () => Date.now()
const json = (v, fallback) => { try { return JSON.parse(v) } catch { return fallback } }
const count = (row) => Number(row?.n ?? 0)

export function createRepo(db) {
  const repo = {
    db,

    // ── Users ──
    userByEmail: (email) => db.get('SELECT * FROM users WHERE email = ?', normEmail(email)).then(numbers),
    userById: (id) => db.get('SELECT * FROM users WHERE id = ?', id).then(numbers),
    async createUser(email, name = '') {
      const id = randomId()
      await db.run('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)', id, normEmail(email), name, now())
      return repo.userById(id)
    },
    updateUser: (id, { name }) => db.run('UPDATE users SET name = ? WHERE id = ?', name, id),
    touchLogin: (id) => db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now(), id),

    // ── Instance owner and settings ──
    owner: () => db.get('SELECT * FROM users WHERE is_owner = 1').then(numbers),
    /** Makes `userId` the owner (there is exactly one: the previous owner, if any, stops being it) */
    setOwner: (userId) => db.tx(async () => {
      await db.run('UPDATE users SET is_owner = 0 WHERE is_owner = 1')
      await db.run('UPDATE users SET is_owner = 1 WHERE id = ?', userId)
    }),
    setting: async (key) => json((await db.get('SELECT value FROM instance_settings WHERE key = ?', key))?.value, null),
    setSetting: (key, value) => db.run(`INSERT INTO instance_settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, key, JSON.stringify(value), now()),
    deleteSetting: (key) => db.run('DELETE FROM instance_settings WHERE key = ?', key),

    // ── Sessions ──
    async createSession({ tokenHash, userId, ttlMs, userAgent = '', activeAppId = null }) {
      const id = randomId()
      const t = now()
      await db.run('INSERT INTO sessions (id, token_hash, user_id, active_app_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, tokenHash, userId, activeAppId, t, t + ttlMs, t, String(userAgent).slice(0, 200))
      return id
    },
    sessionByTokenHash: (hash) => db.get('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?', hash, now()).then(numbers),
    touchSession: (id, ttlMs) => db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', now(), now() + ttlMs, id),
    setActiveApp: (sessionId, appId) => db.run('UPDATE sessions SET active_app_id = ? WHERE id = ?', appId, sessionId),
    deleteSession: (id) => db.run('DELETE FROM sessions WHERE id = ?', id),
    async deleteExpired() {
      const t = now()
      await db.run('DELETE FROM sessions WHERE expires_at <= ?', t)
      await db.run('DELETE FROM otp_codes WHERE expires_at <= ?', t - 24 * 3600e3)
      await db.run('DELETE FROM challenges WHERE expires_at <= ?', t)
      await db.run('DELETE FROM oauth_tokens WHERE expires_at <= ?', t)
      await db.run('DELETE FROM jwt_jti WHERE expires_at <= ?', t)
    },

    // ── One-time codes ──
    async createOtp({ email, codeHash, ttlMs }) {
      const t = now()
      await db.tx(async () => {
        await db.run('UPDATE otp_codes SET used_at = ? WHERE email = ? AND used_at IS NULL', t, normEmail(email))
        await db.run('INSERT INTO otp_codes (id, email, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', randomId(), normEmail(email), codeHash, t, t + ttlMs)
      })
    },
    countOtpsSince: async (email, since) => count(await db.get('SELECT COUNT(*) AS n FROM otp_codes WHERE email = ? AND created_at > ?', normEmail(email), since)),
    activeOtp: (email) => db.get('SELECT * FROM otp_codes WHERE email = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1', normEmail(email), now()).then(numbers),
    otpAttempt: (id) => db.run('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?', id),
    useOtp: (id) => db.run('UPDATE otp_codes SET used_at = ? WHERE id = ?', now(), id),

    // ── WebAuthn challenges and passkeys ──
    async createChallenge({ challenge, userId = null, kind, ttlMs = 5 * 60e3 }) {
      const id = randomId()
      await db.run('INSERT INTO challenges (id, challenge, user_id, kind, expires_at) VALUES (?, ?, ?, ?, ?)', id, challenge, userId, kind, now() + ttlMs)
      return id
    },
    async takeChallenge(id, kind) {
      if (!id) return null
      return db.tx(async () => {
        const c = await db.get('SELECT * FROM challenges WHERE id = ? AND kind = ? AND expires_at > ?', id, kind, now())
        await db.run('DELETE FROM challenges WHERE id = ?', id)
        return c
      })
    },
    passkeysOf: async (userId) => (await db.all('SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at', userId)).map(parsePasskey),
    passkeyByCredentialId: async (cid) => parsePasskey(await db.get('SELECT * FROM passkeys WHERE credential_id = ?', String(cid ?? ''))),
    addPasskey: ({ userId, credentialId, publicKey, counter, transports, name, aaguid, synced, browser, os }) => db.run(
      'INSERT INTO passkeys (id, user_id, credential_id, public_key, counter, transports, name, aaguid, synced, browser, os, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      randomId(), userId, credentialId, publicKey, counter, JSON.stringify(transports || []), name || 'Passkey', aaguid ?? null, synced == null ? null : Number(synced), browser ?? null, os ?? null, now()),
    usePasskey: (id, { counter, synced }) => db.run('UPDATE passkeys SET counter = ?, synced = ?, last_used_at = ? WHERE id = ?', counter, Number(synced), now(), id),
    renamePasskey: (userId, id, name) => db.run('UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?', name, id, userId),
    deletePasskey: (userId, id) => db.run('DELETE FROM passkeys WHERE id = ? AND user_id = ?', id, userId),

    // ── Applications ──
    appById: async (id) => parseApp(await db.get('SELECT * FROM apps WHERE id = ?', id)),
    appBySlug: async (slug) => parseApp(await db.get('SELECT * FROM apps WHERE slug = ?', slug)),
    async createApp({ name, slug, adminId }) {
      const id = randomId()
      await db.tx(async () => {
        await db.run('INSERT INTO apps (id, slug, name, created_at) VALUES (?, ?, ?, ?)', id, slug, name, now())
        if (adminId) await db.run('INSERT INTO memberships (app_id, user_id, role, created_at) VALUES (?, ?, ?, ?)', id, adminId, 'admin', now())
      })
      return repo.appById(id)
    },
    renameApp: (id, name) => db.run('UPDATE apps SET name = ? WHERE id = ?', name, id),
    setAppBounces: (id, bounces) => db.run("UPDATE apps SET bounces = ?, bounce_state = '{}' WHERE id = ?", JSON.stringify(bounces || {}), id),
    /** Not when the settings changed during the check */
    setBounceState: (id, state, bounces) => db.run('UPDATE apps SET bounce_state = ? WHERE id = ? AND bounces = ?', JSON.stringify(state), id, JSON.stringify(bounces)),
    appsWithBounceMailbox: async () => (await db.all("SELECT * FROM apps WHERE bounces <> '{}' ORDER BY id")).map(parseApp).filter(a => a.bounces.host),
    deleteApp: (id) => db.run('DELETE FROM apps WHERE id = ?', id),
    /** Applications of a user with their role in each: every application for the instance owner (admin) */
    appsOfUser: async (userId) => (await db.all(`SELECT a.*, CASE WHEN u.is_owner = 1 THEN 'admin' ELSE m.role END AS role
      FROM users u CROSS JOIN apps a LEFT JOIN memberships m ON m.app_id = a.id AND m.user_id = u.id
      WHERE u.id = ? AND (u.is_owner = 1 OR m.user_id IS NOT NULL) ORDER BY a.name`, userId)).map(parseApp),
    /** Every user with the number of applications they belong to */
    allUsers: async () => (await db.all(`SELECT u.id, u.email, u.name, u.is_owner, u.created_at, u.last_login_at,
      (SELECT COUNT(*) FROM memberships m WHERE m.user_id = u.id) AS apps FROM users u ORDER BY u.email`)).map(u => ({ ...numbers(u), apps: Number(u.apps), is_owner: Number(u.is_owner) })),
    /** Deletes a user: their memberships, sessions and passkeys go with them */
    deleteUser: (id) => db.run('DELETE FROM users WHERE id = ? AND is_owner = 0', id),
    allApps: async () => (await db.all(`SELECT a.*, (SELECT COUNT(*) FROM memberships m WHERE m.app_id = a.id) AS members
      FROM apps a ORDER BY a.name`)).map(a => ({ ...parseApp(a), members: Number(a.members) })),

    // ── Email services (`appId` null: the ones shared with every application) ──
    mailServices: async (appId) => (await (appId
      ? db.all('SELECT * FROM mail_services WHERE app_id = ? ORDER BY name', appId)
      : db.all('SELECT * FROM mail_services WHERE app_id IS NULL ORDER BY name'))).map(parseMailService),
    mailService: async (id) => parseMailService(await db.get('SELECT * FROM mail_services WHERE id = ?', id)),
    async createMailService({ appId, name, smtp }) {
      const id = randomId()
      await db.run('INSERT INTO mail_services (id, app_id, name, smtp, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, appId, name, JSON.stringify(smtp), now(), now())
      return repo.mailService(id)
    },
    updateMailService: (id, { name, smtp }) => db.run('UPDATE mail_services SET name = ?, smtp = ?, updated_at = ? WHERE id = ?', name, JSON.stringify(smtp), now(), id),
    /** The applications that used it are left without a service */
    deleteMailService: (id) => db.tx(async () => {
      await db.run('UPDATE apps SET mail_service = NULL WHERE mail_service = ?', id)
      await db.run('DELETE FROM mail_services WHERE id = ?', id)
    }),
    useMailService: (appId, id) => db.run('UPDATE apps SET mail_service = ? WHERE id = ?', id, appId),
    /** Service id → number of applications that send with it */
    mailServiceUse: async () => new Map((await db.all('SELECT mail_service AS id, COUNT(*) AS n FROM apps WHERE mail_service IS NOT NULL GROUP BY mail_service')).map(r => [r.id, Number(r.n)])),

    // ── Memberships and invitations ──
    membership: (appId, userId) => db.get('SELECT * FROM memberships WHERE app_id = ? AND user_id = ?', appId, userId),
    members: async (appId) => (await db.all(`SELECT u.id, u.email, u.name, m.role, m.created_at FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.app_id = ? ORDER BY u.email`, appId)).map(numbers),
    addMember: (appId, userId, role) => db.run(`INSERT INTO memberships (app_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (app_id, user_id) DO NOTHING`, appId, userId, role, now()),
    setRole: (appId, userId, role) => db.run('UPDATE memberships SET role = ? WHERE app_id = ? AND user_id = ?', role, appId, userId),
    removeMember: (appId, userId) => db.run('DELETE FROM memberships WHERE app_id = ? AND user_id = ?', appId, userId),
    async invite({ appId, email, role, invitedBy }) {
      await db.run(`INSERT INTO invitations (id, app_id, email, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (app_id, email) DO UPDATE SET role = excluded.role, accepted_at = NULL, created_at = excluded.created_at`,
      randomId(), appId, normEmail(email), role, invitedBy, now())
      return numbers(await db.get('SELECT * FROM invitations WHERE app_id = ? AND email = ?', appId, normEmail(email)))
    },
    invitations: async (appId) => (await db.all('SELECT * FROM invitations WHERE app_id = ? AND accepted_at IS NULL ORDER BY created_at', appId)).map(numbers),
    pendingInvitationsFor: (email) => db.all('SELECT * FROM invitations WHERE email = ? AND accepted_at IS NULL', normEmail(email)),
    deleteInvitation: (appId, id) => db.run('DELETE FROM invitations WHERE id = ? AND app_id = ?', id, appId),
    /** Turns the pending invitations of an email into memberships */
    acceptInvitations(user) {
      return db.tx(async () => {
        const list = await repo.pendingInvitationsFor(user.email)
        for (const inv of list) {
          await repo.addMember(inv.app_id, user.id, inv.role)
          await db.run('UPDATE invitations SET accepted_at = ? WHERE id = ?', now(), inv.id)
        }
        return list.length
      })
    },

    // ── API keys ──
    async createApiKey({ appId, name, prefix, keyHash, createdBy }) {
      const id = randomId()
      await db.run('INSERT INTO api_keys (id, app_id, name, prefix, key_hash, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, appId, name, prefix, keyHash, createdBy, now())
      return numbers(await db.get('SELECT id, app_id, name, prefix, created_at FROM api_keys WHERE id = ?', id))
    },
    apiKeys: async (appId) => (await db.all('SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE app_id = ? ORDER BY created_at DESC', appId)).map(numbers),
    apiKeyByPrefix: (prefix) => db.get('SELECT * FROM api_keys WHERE prefix = ? AND revoked_at IS NULL', prefix).then(numbers),
    touchApiKey: (id) => db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), id),
    revokeApiKey: (appId, id) => db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND app_id = ? AND revoked_at IS NULL', now(), id, appId),

    // ── API clients (private_key_jwt) ──
    async createApiClient({ appId, name, scopes, jwksUri, createdBy }) {
      const id = `tplc_${randomToken(15).replace(/[^A-Za-z0-9]/g, '').slice(0, 16).padEnd(16, '0')}`
      await db.run('INSERT INTO api_clients (id, app_id, name, scopes, jwks_uri, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, appId, name, scopes.join(' '), jwksUri ?? null, createdBy ?? null, now())
      return repo.apiClient(id)
    },
    apiClient: async (id) => parseClient(await db.get('SELECT * FROM api_clients WHERE id = ?', id)),
    apiClients: async (appId) => (await db.all('SELECT * FROM api_clients WHERE app_id = ? ORDER BY created_at DESC', appId)).map(parseClient),
    async updateApiClient(id, { name, scopes, jwksUri, disabled }) {
      const sets = []
      const params = []
      if (name !== undefined) { sets.push('name = ?'); params.push(name) }
      if (scopes !== undefined) { sets.push('scopes = ?'); params.push(scopes.join(' ')) }
      if (jwksUri !== undefined) { sets.push('jwks_uri = ?', 'jwks = NULL', 'jwks_fetched_at = NULL'); params.push(jwksUri) }
      if (disabled !== undefined) { sets.push('disabled_at = ?'); params.push(disabled ? now() : null) }
      if (sets.length) await db.run(`UPDATE api_clients SET ${sets.join(', ')} WHERE id = ?`, ...params, id)
    },
    deleteApiClient: (appId, id) => db.run('DELETE FROM api_clients WHERE id = ? AND app_id = ?', id, appId),
    touchApiClient: (id) => db.run('UPDATE api_clients SET last_used_at = ? WHERE id = ?', now(), id),
    cacheJwks: (id, jwks) => db.run('UPDATE api_clients SET jwks = ?, jwks_fetched_at = ? WHERE id = ?', JSON.stringify(jwks), now(), id),
    clientKeys: async (clientId) => (await db.all('SELECT id, kid, jwk, created_at FROM api_client_keys WHERE client_id = ? ORDER BY created_at', clientId))
      .map(k => ({ ...numbers(k), jwk: json(k.jwk, {}) })),
    addClientKey: async (clientId, kid, jwk) => {
      const id = randomId()
      const r = await db.run('INSERT INTO api_client_keys (id, client_id, kid, jwk, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (client_id, kid) DO NOTHING',
        id, clientId, kid, JSON.stringify(jwk), now())
      return r.changes ? id : null
    },
    deleteClientKey: (clientId, id) => db.run('DELETE FROM api_client_keys WHERE id = ? AND client_id = ?', id, clientId),
    /** Records an assertion id: false when it was already used (replay) */
    useJti: async (clientId, jti, expiresAt) => (await db.run('INSERT INTO jwt_jti (client_id, jti, expires_at) VALUES (?, ?, ?) ON CONFLICT (client_id, jti) DO NOTHING',
      clientId, jti, expiresAt)).changes === 1,
    createAccessToken: ({ tokenHash, clientId, scopes, ttlMs }) => db.run('INSERT INTO oauth_tokens (token_hash, client_id, scopes, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      tokenHash, clientId, scopes.join(' '), now() + ttlMs, now()),
    accessToken: async (tokenHash) => {
      const row = await db.get('SELECT * FROM oauth_tokens WHERE token_hash = ? AND expires_at > ?', tokenHash, now())
      return row ? { ...numbers(row), scopes: row.scopes.split(' ').filter(Boolean) } : null
    },
    revokeClientTokens: (clientId) => db.run('DELETE FROM oauth_tokens WHERE client_id = ?', clientId),

    // ── Messages (send queue + log) ──
    async enqueue(m) {
      const id = randomId()
      const t = now()
      await db.run(`INSERT INTO messages (id, app_id, api_key_id, api_client_id, user_id, kind, template, template_version, locale, recipients, subject, payload, status,
        attempts, next_attempt_at, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?, ?)`,
      id, m.appId, m.apiKeyId ?? null, m.apiClientId ?? null, m.userId ?? null, m.kind, m.template ?? null, m.templateVersion ? JSON.stringify(m.templateVersion) : null,
      m.locale ?? null, JSON.stringify(m.recipients),
      m.subject || '', JSON.stringify(m.payload), t, m.idempotencyKey ?? null, t, t)
      return repo.message(m.appId, id)
    },
    messageByIdempotencyKey: async (appId, key) => parseMessage(await db.get('SELECT * FROM messages WHERE app_id = ? AND idempotency_key = ?', appId, key)),
    message: async (appId, id) => parseMessage(await db.get('SELECT * FROM messages WHERE app_id = ? AND id = ?', appId, id)),
    messageBySmtpId: async (appId, smtpId) => parseMessage(await db.get('SELECT * FROM messages WHERE app_id = ? AND smtp_message_id = ? LIMIT 1', appId, smtpId)),
    /**
     * Send history, newest first. Filters: `status`, `template`, `q` (part of a recipient's address),
     * `since` / `until` (created_at, ms) and `before` (cursor: the created_at of the last row already shown).
     */
    async messages(appId, { limit = 50, before = null, status = null, template = null, q = null, since = null, until = null } = {}) {
      const where = ['app_id = ?']
      const args = [appId]
      const add = (sql, v) => { if (v != null && v !== '') { where.push(sql); args.push(v) } }
      add('created_at < ?', before)
      add('status = ?', status)
      add('template = ?', template)
      add("LOWER(recipients) LIKE ? ESCAPE '\\'", q ? `%${String(q).toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%` : null)
      add('created_at >= ?', since)
      add('created_at < ?', until)
      const rows = await db.all(`SELECT * FROM messages WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`,
        ...args, Math.min(Number(limit) || 50, 200))
      return rows.map(parseMessage)
    },
    /** Templates that appear in an application's send history */
    messageTemplates: async (appId) => (await db.all('SELECT DISTINCT template FROM messages WHERE app_id = ? AND template IS NOT NULL ORDER BY template', appId)).map(r => r.template),
    /** Sends since `since`: totals per status, per day (`days` buckets of 24 h from `since`) and the latest failures */
    async messageStats(appId, { since, days }) {
      const rows = await db.all(`SELECT status, (created_at - ?) / 86400000 AS day, COUNT(*) AS n FROM messages
        WHERE app_id = ? AND created_at >= ? GROUP BY status, day`, since, appId, since)
      const totals = { queued: 0, sending: 0, sent: 0, bounced: 0, failed: 0 }
      const perDay = Array.from({ length: days }, (_, i) => ({ day: since + i * 86400e3, queued: 0, sending: 0, sent: 0, bounced: 0, failed: 0 }))
      for (const r of rows) {
        const n = Number(r.n)
        totals[r.status] = (totals[r.status] ?? 0) + n
        const d = perDay[Math.floor(Number(r.day))]
        if (d) d[r.status] = (d[r.status] ?? 0) + n
      }
      const failures = (await db.all("SELECT * FROM messages WHERE app_id = ? AND status IN ('failed', 'bounced') AND created_at >= ? ORDER BY created_at DESC LIMIT 5", appId, since)).map(parseMessage)
      return { totals, perDay, failures }
    },
    /** A failed message goes back to the queue with a fresh count of attempts (not when its content was purged) */
    retryMessage: async (appId, id) => (await db.run(`UPDATE messages SET status = 'queued', attempts = 0, next_attempt_at = ?, updated_at = ?
      WHERE app_id = ? AND id = ? AND status = 'failed' AND payload <> '{"purged":true}'`, now(), now(), appId, id)).changes,
    countRecentSends: async (appId, since) => count(await db.get('SELECT COUNT(*) AS n FROM messages WHERE app_id = ? AND created_at > ?', appId, since)),
    /** Claims the next due message (queued → sending). Postgres: safe with several instances (SKIP LOCKED) */
    async claimNext() {
      if (db.driver === 'postgres') {
        const row = await db.get(`UPDATE messages SET status = 'sending', attempts = attempts + 1, updated_at = ?
          WHERE id = (SELECT id FROM messages WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING *`, now(), now())
        return parseMessage(row)
      }
      return db.tx(async () => {
        const m = await db.get("SELECT * FROM messages WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT 1", now())
        if (!m) return null
        await db.run("UPDATE messages SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ?", now(), m.id)
        return parseMessage({ ...m, status: 'sending', attempts: Number(m.attempts) + 1 })
      })
    },
    markSent: (id, smtpMessageId, service = null) => db.run("UPDATE messages SET status = 'sent', smtp_message_id = ?, service = ?, sent_at = ?, updated_at = ?, last_error = NULL WHERE id = ?",
      smtpMessageId, service, now(), now(), id),
    markRetry: (id, error, nextAt) => db.run("UPDATE messages SET status = 'queued', last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?", error, nextAt, now(), id),
    markFailed: (id, error) => db.run("UPDATE messages SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?", error, now(), id),
    /** A message that left but did not reach some recipient (a failed one stays failed) */
    markBounced: (id) => db.run("UPDATE messages SET status = 'bounced', updated_at = ? WHERE id = ? AND status = 'sent'", now(), id),

    // ── Bounces and suppressed addresses ──
    addBounce: async (b) => (await db.run(`INSERT INTO bounces (message_id, app_id, address, status, reason, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (message_id, address) DO NOTHING`, b.messageId, b.appId, b.address, b.status ?? null, b.reason || '', b.source, now())).changes === 1,
    bouncesOf: async (messageId) => (await db.all('SELECT * FROM bounces WHERE message_id = ? ORDER BY address', messageId)).map(numbers),
    suppress: (s) => db.run(`INSERT INTO suppressions (app_id, address, status, reason, message_id, created_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (app_id, address) DO NOTHING`, s.appId, s.address, s.status ?? null, s.reason || '', s.messageId ?? null, now()),
    /** Newest first; `q`: part of the address */
    suppressions: async (appId, { limit = 100, q = null } = {}) => (await db.all(`SELECT * FROM suppressions WHERE app_id = ? AND address LIKE ? ESCAPE '\\'
      ORDER BY created_at DESC, address LIMIT ?`, appId, `%${String(q || '').toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%`, Math.min(Number(limit) || 100, 1000))).map(numbers),
    suppressed: async (appId, addresses) => addresses.length
      ? (await db.all(`SELECT * FROM suppressions WHERE app_id = ? AND address IN (${addresses.map(() => '?').join(', ')})`, appId, ...addresses)).map(numbers) : [],
    unsuppress: async (appId, address) => (await db.run('DELETE FROM suppressions WHERE app_id = ? AND address = ?', appId, address)).changes,
    /** Messages left in `sending` by a crash go back to the queue */
    requeueStuck: (olderThanMs) => db.run("UPDATE messages SET status = 'queued', updated_at = ? WHERE status = 'sending' AND updated_at < ?", now(), now() - olderThanMs),
    /** Retention: drops the content (HTML, text, attachments) of finished messages older than `before`; metadata stays */
    purgePayloads: async (before) => (await db.run(`UPDATE messages SET payload = '{"purged":true}', updated_at = ?
      WHERE status IN ('sent', 'bounced', 'failed') AND created_at < ? AND payload <> '{"purged":true}'`, now(), before)).changes,

    // ── Files (db storage driver) ──
    files: (appId) => db.all('SELECT path, hash FROM files WHERE app_id = ?', appId),
    /** Changes whenever a file of the app is added, changed or removed */
    filesStamp: async (appId) => {
      const r = await db.get('SELECT COUNT(*) AS n, MAX(updated_at) AS m FROM files WHERE app_id = ?', appId)
      return `${Number(r?.n ?? 0)}:${Number(r?.m ?? 0)}`
    },
    fileContents: (appId) => db.all('SELECT path, content FROM files WHERE app_id = ?', appId),
    putFile: (appId, path, content, hash) => db.run(`INSERT INTO files (app_id, path, content, hash, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (app_id, path) DO UPDATE SET content = excluded.content, hash = excluded.hash, updated_at = excluded.updated_at`,
    appId, path, content, hash, now()),
    deleteFile: (appId, path) => db.run('DELETE FROM files WHERE app_id = ? AND path = ?', appId, path),

    // ── Template versions (db storage) ──
    versions: async (appId, kind, docId, limit = 50) => (await db.all(`SELECT id, number, message, author_name, author_email, hash, created_at
      FROM versions WHERE app_id = ? AND kind = ? AND doc_id = ? ORDER BY number DESC LIMIT ?`, appId, kind, docId, Math.min(Number(limit) || 50, 200))).map(numbers),
    versionByNumber: (appId, kind, docId, number) => db.get('SELECT id FROM versions WHERE app_id = ? AND kind = ? AND doc_id = ? AND number = ?', appId, kind, docId, number),
    version: async (appId, kind, docId, id) => parseVersion(await db.get('SELECT * FROM versions WHERE app_id = ? AND kind = ? AND doc_id = ? AND id = ?', appId, kind, docId, id)),
    /** Next number of the document, assigned inside the transaction (UNIQUE guards concurrent saves) */
    async createVersion({ appId, kind, docId, message, authorName, authorEmail, files, hash }) {
      const id = randomId()
      await db.tx(async () => {
        const last = await db.get('SELECT MAX(number) AS n FROM versions WHERE app_id = ? AND kind = ? AND doc_id = ?', appId, kind, docId)
        await db.run(`INSERT INTO versions (id, app_id, kind, doc_id, number, message, author_name, author_email, files, hash, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, appId, kind, docId, Number(last?.n ?? 0) + 1, message, authorName || '', authorEmail || '',
        JSON.stringify(files), hash, now())
      })
      return repo.version(appId, kind, docId, id)
    },
  }
  return repo
}

export const normEmail = (e) => String(e || '').trim().toLowerCase()

// timestamps and counters as numbers (Postgres BIGINT may come back as strings)
const NUMERIC = ['jwks_fetched_at', 'disabled_at', 'created_at', 'expires_at', 'last_seen_at', 'last_login_at', 'used_at', 'last_used_at', 'revoked_at', 'accepted_at',
  'attempts', 'counter', 'next_attempt_at', 'updated_at', 'sent_at']
function numbers(row) {
  if (!row) return row ?? null
  for (const k of NUMERIC) if (row[k] != null && typeof row[k] !== 'number') row[k] = Number(row[k])
  return row
}
function parseClient(c) {
  return c ? { ...numbers(c), scopes: String(c.scopes || '').split(' ').filter(Boolean), jwks: json(c.jwks, null) } : null
}
function parseApp(o) {
  return o ? { ...numbers(o), bounces: json(o.bounces, {}), bounceState: json(o.bounce_state, {}) } : null
}
function parseMailService(s) {
  return s ? { ...numbers(s), smtp: json(s.smtp, {}) } : null
}
function parsePasskey(p) {
  return p ? { ...numbers(p), transports: json(p.transports, []) } : null
}
function parseVersion(v) {
  return v ? { ...numbers(v), number: Number(v.number), files: json(v.files, {}) } : null
}
function parseMessage(m) {
  return m ? { ...numbers(m), recipients: json(m.recipients, {}), payload: json(m.payload, {}), template_version: json(m.template_version, null) } : null
}
