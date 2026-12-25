// Schema migrations, append only. Portable SQL: TEXT ids, timestamps in ms (`t.bigint`: INTEGER in SQLite,
// BIGINT in Postgres) and binary content (`t.blob`: BLOB · BYTEA).
export const MIGRATIONS = [
  (t) => `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    created_at ${t.bigint} NOT NULL,
    last_login_at ${t.bigint}
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    active_org_id TEXT,
    created_at ${t.bigint} NOT NULL,
    expires_at ${t.bigint} NOT NULL,
    last_seen_at ${t.bigint} NOT NULL,
    user_agent TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE otp_codes (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at ${t.bigint} NOT NULL,
    expires_at ${t.bigint} NOT NULL,
    used_at ${t.bigint}
  );
  CREATE INDEX otp_codes_email ON otp_codes(email, created_at);

  CREATE TABLE passkeys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    credential_id TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports TEXT NOT NULL DEFAULT '[]',
    name TEXT NOT NULL DEFAULT '',
    created_at ${t.bigint} NOT NULL,
    last_used_at ${t.bigint}
  );

  CREATE TABLE challenges (
    id TEXT PRIMARY KEY,
    challenge TEXT NOT NULL,
    user_id TEXT,
    kind TEXT NOT NULL,
    expires_at ${t.bigint} NOT NULL
  );

  CREATE TABLE orgs (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    created_at ${t.bigint} NOT NULL,
    smtp TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE memberships (
    org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    created_at ${t.bigint} NOT NULL,
    PRIMARY KEY (org_id, user_id)
  );

  CREATE TABLE invitations (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL,
    invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at ${t.bigint} NOT NULL,
    accepted_at ${t.bigint},
    UNIQUE (org_id, email)
  );

  CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL UNIQUE,
    key_hash TEXT NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at ${t.bigint} NOT NULL,
    last_used_at ${t.bigint},
    revoked_at ${t.bigint}
  );

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    api_key_id TEXT,
    user_id TEXT,
    kind TEXT NOT NULL,
    template TEXT,
    locale TEXT,
    recipients TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    payload TEXT NOT NULL,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at ${t.bigint} NOT NULL,
    last_error TEXT,
    smtp_message_id TEXT,
    idempotency_key TEXT,
    created_at ${t.bigint} NOT NULL,
    updated_at ${t.bigint} NOT NULL,
    sent_at ${t.bigint},
    UNIQUE (org_id, idempotency_key)
  );
  CREATE INDEX messages_queue ON messages(status, next_attempt_at);
  CREATE INDEX messages_org ON messages(org_id, created_at);

  CREATE TABLE files (
    org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    content ${t.blob} NOT NULL,
    hash TEXT NOT NULL,
    updated_at ${t.bigint} NOT NULL,
    PRIMARY KEY (org_id, path)
  );
  `,
  // template versions (db storage; with fs storage versions are git commits)
  (t) => `
  CREATE TABLE versions (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    author_name TEXT NOT NULL DEFAULT '',
    author_email TEXT NOT NULL DEFAULT '',
    files TEXT NOT NULL,
    hash TEXT NOT NULL,
    created_at ${t.bigint} NOT NULL,
    UNIQUE (org_id, kind, doc_id, number)
  );
  `,
  // version of the template a message was sent with (`/v1/send { version }`), JSON { number, rev, short }
  () => 'ALTER TABLE messages ADD COLUMN template_version TEXT',
  // organizations are called applications (SQLite ≥ 3.25 and Postgres rename columns in place; foreign keys,
  // indexes and UNIQUE constraints follow the renamed table and columns)
  () => `
  ALTER TABLE orgs RENAME TO apps;
  ALTER TABLE sessions RENAME COLUMN active_org_id TO active_app_id;
  ALTER TABLE memberships RENAME COLUMN org_id TO app_id;
  ALTER TABLE invitations RENAME COLUMN org_id TO app_id;
  ALTER TABLE api_keys RENAME COLUMN org_id TO app_id;
  ALTER TABLE messages RENAME COLUMN org_id TO app_id;
  ALTER TABLE files RENAME COLUMN org_id TO app_id;
  ALTER TABLE versions RENAME COLUMN org_id TO app_id;
  `,
  // the instance owner (exactly one, enforced by the partial unique index) and instance-wide settings
  // (system SMTP, setup state) as JSON values
  (t) => `
  ALTER TABLE users ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX users_single_owner ON users(is_owner) WHERE is_owner = 1;
  CREATE TABLE instance_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at ${t.bigint} NOT NULL
  );
  `,
  // application roles are admin / member: owner, admin → admin; editor, viewer → member (the owner is now
  // the instance's, users.is_owner)
  () => `
  UPDATE memberships SET role = CASE WHEN role IN ('owner', 'admin') THEN 'admin' ELSE 'member' END;
  UPDATE invitations SET role = CASE WHEN role IN ('owner', 'admin') THEN 'admin' ELSE 'member' END;
  `,
  // API clients that authenticate with private_key_jwt (RFC 7523): their public keys (or a jwks_uri, whose
  // JWKS is cached here), the opaque access tokens they get (hashed) and the assertion ids already used
  (t) => `
  CREATE TABLE api_clients (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    scopes TEXT NOT NULL,
    jwks_uri TEXT,
    jwks TEXT,
    jwks_fetched_at ${t.bigint},
    disabled_at ${t.bigint},
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at ${t.bigint} NOT NULL,
    last_used_at ${t.bigint}
  );
  CREATE INDEX api_clients_app ON api_clients(app_id);
  CREATE TABLE api_client_keys (
    id TEXT PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES api_clients(id) ON DELETE CASCADE,
    kid TEXT NOT NULL,
    jwk TEXT NOT NULL,
    created_at ${t.bigint} NOT NULL,
    UNIQUE (client_id, kid)
  );
  CREATE TABLE oauth_tokens (
    token_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL REFERENCES api_clients(id) ON DELETE CASCADE,
    scopes TEXT NOT NULL,
    expires_at ${t.bigint} NOT NULL,
    created_at ${t.bigint} NOT NULL
  );
  CREATE TABLE jwt_jti (
    client_id TEXT NOT NULL REFERENCES api_clients(id) ON DELETE CASCADE,
    jti TEXT NOT NULL,
    expires_at ${t.bigint} NOT NULL,
    PRIMARY KEY (client_id, jti)
  );
  ALTER TABLE messages ADD COLUMN api_client_id TEXT;
  `,

  // to recognise a passkey: who keeps it, whether it is synced (NULL: not known) and where it was created
  () => `
  ALTER TABLE passkeys ADD COLUMN aaguid TEXT;
  ALTER TABLE passkeys ADD COLUMN synced INTEGER;
  ALTER TABLE passkeys ADD COLUMN browser TEXT;
  ALTER TABLE passkeys ADD COLUMN os TEXT;
  `,

  // recipients that a message did not reach, the addresses that get no more emails, and the application's bounce
  // mailbox (JSON settings; `bounce_state`: how far it was read and the last error)
  (t) => `
  CREATE TABLE bounces (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    status TEXT,
    reason TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL,
    created_at ${t.bigint} NOT NULL,
    PRIMARY KEY (message_id, address)
  );
  CREATE TABLE suppressions (
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    status TEXT,
    reason TEXT NOT NULL DEFAULT '',
    message_id TEXT,
    created_at ${t.bigint} NOT NULL,
    PRIMARY KEY (app_id, address)
  );
  CREATE INDEX messages_smtp_id ON messages(app_id, smtp_message_id);
  ALTER TABLE apps ADD COLUMN bounces TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE apps ADD COLUMN bounce_state TEXT NOT NULL DEFAULT '{}';
  `,

  // email services: a list for each application and one shared with all of them (app_id NULL). The SMTP that an
  // application had becomes its first service (`apps.smtp` is not used any more). `messages.service`: name of the
  // one that delivered it
  (t) => `
  CREATE TABLE mail_services (
    id TEXT PRIMARY KEY,
    app_id TEXT REFERENCES apps(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    smtp TEXT NOT NULL,
    created_at ${t.bigint} NOT NULL,
    updated_at ${t.bigint} NOT NULL
  );
  CREATE INDEX mail_services_app ON mail_services(app_id);
  ALTER TABLE apps ADD COLUMN mail_service TEXT;
  ALTER TABLE messages ADD COLUMN service TEXT;
  INSERT INTO mail_services (id, app_id, name, smtp, created_at, updated_at)
    SELECT 'smtp-' || id, id, 'SMTP', smtp, created_at, created_at FROM apps WHERE smtp <> '{}';
  UPDATE apps SET mail_service = 'smtp-' || id, smtp = '{}' WHERE smtp <> '{}';
  `,
]

/** Applies the pending migrations (each one in a transaction) */
export async function migrate(db, types) {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at ${types.bigint} NOT NULL)`)
  const done = new Set((await db.all('SELECT version FROM schema_migrations')).map(r => Number(r.version)))
  for (const [i, migration] of MIGRATIONS.entries()) {
    const version = i + 1
    if (done.has(version)) continue
    await db.tx(async () => {
      await db.exec(migration(types))
      await db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', version, Date.now())
    })
  }
}
