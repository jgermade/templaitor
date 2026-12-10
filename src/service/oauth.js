// API clients that authenticate with private_key_jwt (OpenID Connect Core §9, RFC 7523) through the OAuth 2.0
// client credentials grant: the client signs a short-lived JWT assertion with its private key, `POST
// /oauth/token` checks it against the client's public keys (registered ones, or its `jwks_uri`) and answers
// an opaque access token (15 minutes) that `/v1/*` accepts like an API key, limited to the client's scopes.
// templaitor stores public keys only: no secret that works for the API is ever stored or sent.
import crypto from 'node:crypto'
import { calculateJwkThumbprint, createLocalJWKSet, decodeJwt, decodeProtectedHeader, errors, jwtVerify } from 'jose'
import { hashToken, randomToken } from './crypto.js'
import { httpError, rateLimiter } from './http.js'
import { clientIp } from './auth.js'
import { safeFetch } from './netguard.js'

/** Signature algorithms accepted for assertions (no `none`, no HMAC) */
export const CLIENT_ALGS = ['RS256', 'PS256', 'ES256', 'EdDSA']
/** Scopes of the send API */
export const SCOPES = ['send', 'render', 'read']
export const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer'
const TOKEN_TTL = 15 * 60e3
const MAX_ASSERTION_LIFETIME = 5 * 60e3
const CLOCK_TOLERANCE = 30 // seconds
const JWKS_REFRESH = 60e3 // an unknown kid refetches the jwks_uri at most once a minute
const JWKS_MAX_AGE = 3600e3 // otherwise the cached JWKS is refetched hourly
const JWKS_MAX_BYTES = 256 * 1024

/** Token error in the RFC 6749 shape (the description never says which check failed) */
class OAuthError extends Error {
  constructor(code, status = 400, reason = '') {
    super(reason || code)
    this.code = code
    this.status = status
  }
}

/** Scopes of a request body: a list or a space-separated string; all must be known */
export function parseScopes(value, { fallback = SCOPES } = {}) {
  if (value === undefined || value === null || value === '') return [...fallback]
  const list = [...new Set((Array.isArray(value) ? value : String(value).split(/\s+/)).map(String).filter(Boolean))]
  const unknown = list.filter(s => !SCOPES.includes(s))
  if (unknown.length) throw httpError(400, `Unknown scope ${unknown.join(', ')} (${SCOPES.join(', ')})`)
  if (!list.length) throw httpError(400, 'A client needs at least one scope')
  return SCOPES.filter(s => list.includes(s))
}

/**
 * A public key pasted by an admin (PEM `PUBLIC KEY` / `CERTIFICATE`, or a JWK as an object or JSON text) →
 * `{ kid, jwk }`. Private keys and symmetric keys are refused; RSA needs 2048 bits, EC P-256, OKP Ed25519.
 */
export async function parsePublicKey(input) {
  let jwk
  if (typeof input === 'string' && input.trim().startsWith('-----BEGIN')) {
    if (/PRIVATE KEY/.test(input)) throw httpError(400, 'That is a private key: paste the public key (the private key stays with the client)')
    let key
    try { key = crypto.createPublicKey(input.trim()) } catch { throw httpError(400, 'Invalid PEM public key') }
    jwk = key.export({ format: 'jwk' })
  } else {
    try { jwk = typeof input === 'string' ? JSON.parse(input) : { ...input } } catch { throw httpError(400, 'A key is a PEM public key or a JWK') }
    if (!jwk || typeof jwk !== 'object' || !jwk.kty) throw httpError(400, 'A key is a PEM public key or a JWK')
    if (jwk.d || jwk.p || jwk.k) throw httpError(400, 'That is a private or symmetric key: paste the public key')
  }
  const kid = typeof jwk.kid === 'string' && jwk.kid ? jwk.kid.slice(0, 200) : null
  let pub
  if (jwk.kty === 'RSA') {
    if (Buffer.from(jwk.n || '', 'base64url').length * 8 < 2048) throw httpError(400, 'RSA keys need at least 2048 bits')
    if (jwk.alg && !['RS256', 'PS256'].includes(jwk.alg)) throw httpError(400, `Algorithm ${jwk.alg} is not accepted (${CLIENT_ALGS.join(', ')})`)
    pub = { kty: 'RSA', n: jwk.n, e: jwk.e, ...(jwk.alg ? { alg: jwk.alg } : {}) }
  } else if (jwk.kty === 'EC') {
    if (jwk.crv !== 'P-256') throw httpError(400, 'EC keys must use the P-256 curve (ES256)')
    pub = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, alg: 'ES256' }
  } else if (jwk.kty === 'OKP') {
    if (jwk.crv !== 'Ed25519') throw httpError(400, 'OKP keys must be Ed25519 (EdDSA)')
    pub = { kty: 'OKP', crv: 'Ed25519', x: jwk.x, alg: 'EdDSA' }
  } else {
    throw httpError(400, `Key type ${jwk.kty} is not accepted (RSA, EC P-256 or Ed25519)`)
  }
  try { crypto.createPublicKey({ key: pub, format: 'jwk' }) } catch { throw httpError(400, 'Invalid public key') }
  return { kid: kid ?? await calculateJwkThumbprint(pub), jwk: pub }
}

/** A `jwks_uri` given by an admin: https only (fetched through the SSRF guard) */
export function checkJwksUri(value) {
  if (value === null || value === '') return null
  let u
  try { u = new URL(String(value)) } catch { throw httpError(400, 'Invalid jwks_uri') }
  if (u.protocol !== 'https:') throw httpError(400, 'jwks_uri must be an https URL')
  return u.href
}

async function defaultJwksFetch(url) {
  const res = await safeFetch(url, { maxBytes: JWKS_MAX_BYTES, signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error(`jwks_uri answered ${res.status}`)
  return JSON.parse(Buffer.from(await res.arrayBuffer()).toString('utf8'))
}

/**
 * @param {object} o
 * @param {(url: string) => Promise<{ keys: object[] }>} [o.jwksFetch] fetches a jwks_uri (tests inject one)
 * @param {number} [o.jwksRefreshMs] after an unknown kid, refetch the jwks_uri if the copy is at least this old
 */
export function createOAuth({ config, repo, log, jwksFetch = defaultJwksFetch, jwksRefreshMs = JWKS_REFRESH }) {
  const base = config.baseUrl.replace(/\/+$/, '')
  const issuer = base
  const tokenEndpoint = `${base}/oauth/token`
  const limiter = rateLimiter({ max: 120, windowMs: 60e3 })
  const jwksCache = new Map() // client id → { jwks, at } (also stored in the database for other instances)

  async function fetchJwks(client) {
    const jwks = await jwksFetch(client.jwks_uri)
    if (!jwks || !Array.isArray(jwks.keys)) throw new Error('jwks_uri did not answer a JWKS')
    // keep the signing public keys of accepted types only
    const keys = []
    for (const k of jwks.keys) {
      if (k.use && k.use !== 'sig') continue
      try { keys.push({ ...(await parsePublicKey(k)).jwk, ...(k.kid ? { kid: String(k.kid) } : {}) }) } catch {}
    }
    const entry = { jwks: { keys }, at: Date.now() }
    jwksCache.set(client.id, entry)
    await repo.cacheJwks(client.id, entry.jwks)
    return entry
  }

  /** Key set of a client: its registered keys, or its jwks_uri's (cached; `refresh` after an unknown kid → null if fetched a moment ago) */
  async function keySetOf(client, { refresh = false } = {}) {
    if (!client.jwks_uri) {
      if (refresh) return null
      const keys = await repo.clientKeys(client.id)
      return createLocalJWKSet({ keys: keys.map(k => ({ ...k.jwk, kid: k.kid })) })
    }
    let entry = jwksCache.get(client.id) ?? (client.jwks ? { jwks: client.jwks, at: client.jwks_fetched_at || 0 } : null)
    if (refresh) {
      if (entry && Date.now() - entry.at < jwksRefreshMs) return null
      entry = await fetchJwks(client)
    } else if (!entry) {
      entry = await fetchJwks(client)
    } else if (Date.now() - entry.at > JWKS_MAX_AGE) {
      entry = await fetchJwks(client).catch((e) => { log?.(`jwks_uri of ${client.id}: ${e.message} (using the cached keys)`); return entry })
    }
    return createLocalJWKSet(entry.jwks)
  }

  /** Verifies a client assertion → the client */
  async function authenticate(assertion) {
    let header, claims
    try {
      header = decodeProtectedHeader(assertion)
      claims = decodeJwt(assertion)
    } catch { throw new OAuthError('invalid_client', 401, 'malformed assertion') }
    if (!CLIENT_ALGS.includes(header.alg)) throw new OAuthError('invalid_client', 401, `algorithm ${header.alg} refused`)
    const clientId = typeof claims.iss === 'string' ? claims.iss : ''
    const client = clientId.startsWith('tplc_') ? await repo.apiClient(clientId) : null
    if (!client) throw new OAuthError('invalid_client', 401, `unknown client ${clientId}`)
    if (client.disabled_at) throw new OAuthError('invalid_client', 401, `client ${clientId} is disabled`)
    const options = {
      algorithms: CLIENT_ALGS, issuer: client.id, subject: client.id, audience: [tokenEndpoint, issuer],
      clockTolerance: CLOCK_TOLERANCE, requiredClaims: ['exp', 'jti'],
    }
    let payload
    try {
      ;({ payload } = await jwtVerify(assertion, await keySetOf(client), options))
    } catch (e) {
      // an unknown kid: the client may have rotated its keys at its jwks_uri
      const retry = e instanceof errors.JWKSNoMatchingKey && await keySetOf(client, { refresh: true }).catch(() => null)
      if (!retry) throw new OAuthError('invalid_client', 401, `client ${clientId}: ${e.code || e.message}`)
      try {
        ;({ payload } = await jwtVerify(assertion, retry, options))
      } catch (e2) { throw new OAuthError('invalid_client', 401, `client ${clientId}: ${e2.code || e2.message}`) }
    }
    const expMs = payload.exp * 1000
    const startMs = (payload.iat ?? payload.nbf ?? Math.floor(Date.now() / 1000)) * 1000
    if (expMs - Math.min(startMs, Date.now()) > MAX_ASSERTION_LIFETIME + CLOCK_TOLERANCE * 1000) {
      throw new OAuthError('invalid_client', 401, `client ${clientId}: assertion lives longer than 5 minutes`)
    }
    if (typeof payload.jti !== 'string' || !payload.jti || payload.jti.length > 200) throw new OAuthError('invalid_client', 401, `client ${clientId}: bad jti`)
    if (!await repo.useJti(client.id, payload.jti, expMs + CLOCK_TOLERANCE * 1000)) {
      throw new OAuthError('invalid_client', 401, `client ${clientId}: assertion replayed (jti ${payload.jti})`)
    }
    return client
  }

  return {
    issuer,
    tokenEndpoint,

    /** RFC 8414 authorization server metadata */
    metadata: () => ({
      issuer,
      token_endpoint: tokenEndpoint,
      grant_types_supported: ['client_credentials'],
      token_endpoint_auth_methods_supported: ['private_key_jwt'],
      token_endpoint_auth_signing_alg_values_supported: CLIENT_ALGS,
      scopes_supported: SCOPES,
      response_types_supported: [],
    }),

    /** `POST /oauth/token` → { status, body } in the RFC 6749 shapes */
    async token(req, body) {
      try {
        if (!limiter.allow(`token:${clientIp(req)}`)) return { status: 429, body: { error: 'slow_down', error_description: 'Too many requests' } }
        if (body.grant_type !== 'client_credentials') throw new OAuthError('unsupported_grant_type', 400, `grant_type ${body.grant_type}`)
        if (body.client_assertion_type !== ASSERTION_TYPE || typeof body.client_assertion !== 'string') {
          throw new OAuthError('invalid_client', 401, 'missing client_assertion (private_key_jwt)')
        }
        if (body.client_id && body.client_id !== decodeJwtSafe(body.client_assertion)?.iss) throw new OAuthError('invalid_client', 401, 'client_id does not match the assertion')
        const client = await authenticate(body.client_assertion)
        const requested = body.scope ? [...new Set(String(body.scope).split(/\s+/).filter(Boolean))] : client.scopes
        if (!requested.length || requested.some(s => !client.scopes.includes(s))) throw new OAuthError('invalid_scope', 400, `client ${client.id} asked for ${body.scope}`)
        const scopes = SCOPES.filter(s => requested.includes(s))
        const token = `tplat_${randomToken(32)}`
        await repo.createAccessToken({ tokenHash: hashToken(config.secret, token), clientId: client.id, scopes, ttlMs: TOKEN_TTL })
        if (!client.last_used_at || Date.now() - client.last_used_at > 60e3) await repo.touchApiClient(client.id)
        return { status: 200, body: { access_token: token, token_type: 'Bearer', expires_in: TOKEN_TTL / 1000, scope: scopes.join(' ') } }
      } catch (e) {
        if (!(e instanceof OAuthError)) throw e
        log?.(`oauth token refused: ${e.message}`)
        const description = { invalid_client: 'Client authentication failed', invalid_scope: 'The requested scope is not granted to this client', unsupported_grant_type: 'Only client_credentials is supported' }[e.code]
        return { status: e.status, body: { error: e.code, error_description: description }, headers: e.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {} }
      }
    },

    /** An access token from `Authorization: Bearer tplat_…` → { client, scopes } or null */
    async accessToken(token) {
      const row = await repo.accessToken(hashToken(config.secret, token))
      if (!row) return null
      const client = await repo.apiClient(row.client_id)
      if (!client || client.disabled_at) return null
      return { client, scopes: row.scopes }
    },
  }
}

function decodeJwtSafe(jwt) {
  try { return decodeJwt(jwt) } catch { return null }
}
