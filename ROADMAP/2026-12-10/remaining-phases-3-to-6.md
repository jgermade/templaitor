# Remaining phases (3–6) of the instance owner, setup and dashboard plan

Written at the end of the session that finished phases 1 and 2, so a new session (on a new branch) can continue.
The full plan, with its decisions and API designs, is
[instance-owner-setup-and-dashboard.md](instance-owner-setup-and-dashboard.md) (unchanged). The
work log is `RECORD/2026-12-10.instance-owner-setup-and-dashboard.WIP.md`.

## Where things are

| Phase | State | Where |
| --- | --- | --- |
| 1. Owner and setup (incl. organizations → applications) | done | branch `claude/beautiful-edison-3nww6p`, commits `5f4c9c2`, `11d6367` |
| 2. Roles (admin / member, owner powers, app-creation policy, ownership transfer) | done | same branch, commit `d65eec5` |
| 3. API clients (`private_key_jwt`) | not started | — |
| 4. Console and routing | not started | — |
| 5. `/history/` and `/admin/` | not started | — |
| 6. Docs and release | not started | — |

The branch `claude/beautiful-edison-3nww6p` is **not merged into `main`** and has no pull request. A new
session either starts its branch from it, or merges it into `main` first (through a PR), then branches from
`main`.

## Next steps

### 3. API clients (`private_key_jwt`)

- Migration 7: `api_clients` (id, app_id, name, client_id, scopes, jwks_uri, disabled_at, created_by,
  created_at, last_used_at), `api_client_keys` (client_id, kid, alg, public JWK), `oauth_tokens` (token_hash,
  client_id, app_id, scopes, expires_at), `jwt_jti` (client_id, jti, expires_at; purged by `maintenance()`).
- `POST /oauth/token` (`client_credentials`, RFC 7523 assertion: `iss = sub = client_id`,
  `aud` = `${baseUrl}/oauth/token`, `exp` ≤ 5 min, single-use `jti`), RFC 6749 error shapes.
  `GET /.well-known/oauth-authorization-server` (RFC 8414).
- `jose` dependency. Algorithms: RS256, PS256, ES256, EdDSA. `none` and HMAC are refused. `jwks_uri` is fetched
  through `safeFetch` and cached (refetched on an unknown `kid`).
- `/v1/*` accepts `Bearer <access token>` next to `tpl_…` keys (`apiKeyApp` in `src/service/app.js`). Scopes:
  `send` (`/v1/send`), `render` (`/v1/render`), `read` (templates, versions, messages).
- Admin routes `/apps/:id/clients` (list, create, patch, delete; keys add and remove), documented in
  `site/api/index.html` with `data-route` (the site test requires it).
- Tests: valid assertion, wrong `aud`, expired, replayed `jti`, unknown `kid`, rotation through `jwks_uri`,
  `alg: none` and HS256 refused, disabled client, scope checks.

### 4. Console and routing

- A second Vite entry (`console/`). `/editor/` serves the editor and the console serves the rest: `/` (dashboard),
  `/login/`, `/account/`, and `/setup/` (moved in from `src/service/setup-page.js`).

### 5. `/history/` and `/admin/`

- Move the settings dialog's tabs (`editor/src/views/ServiceSettings.svelte`, including the temporary
  **Instance** tab from phase 2) to pages.
- **API access**: keys and clients.
- **History**: filters, detail, and retry (`POST /apps/:id/messages/:mid/retry`).
- **Stats**: `GET /apps/:id/stats`.
- **Instance admin**: users, system SMTP and sign-up policy.

### 6. Docs and release

- README: pages, and `private_key_jwt` with client examples in Node and Python.
- `templaitor.server.example.yml`.
- Helm notes: the setup token is printed in the pod log.
- Release and RECORD close.

```mermaid
gantt
    title Remaining phases (from the next session)
    dateFormat YYYY-MM-DD
    excludes weekends
    section API clients
    Migration, clients, keys, jwks_uri     :j1, 2026-12-11, 2d
    Token endpoint, scopes and discovery   :j2, after j1, 2d
    Tests and API docs                     :j3, after j2, 1d
    section Console
    Console entry and routing              :c1, after j3, 2d
    Login, setup, dashboard and account    :c2, after c1, 2d
    section History and admin
    History with filters, detail, retry    :d1, after c2, 2d
    Admin for app and instance             :d2, after c2, 3d
    section Release
    Docs, Helm notes and release           :e1, after d1 d2, 1d
```
