# Instance owner, setup mode and dashboard

Request (owner, 2026-12-10): the hosted service gets a **dashboard** that leads to `/editor/`, `/history/`,
`/admin/`, etc.; three kinds of users — **owner** (of the instance), **admin** and **member** (per
application); and a templaitor **without an owner starts in setup mode**. Setup takes a token generated in the
terminal, the new owner's email and the SMTP configuration, sends a one-time code to that email and, once the
code is verified, stores the owner and the SMTP configuration.

Decisions (owner, 2026-12-10):

| Topic | Decision |
| --- | --- |
| Organizations | Kept, and renamed **applications** everywhere users see them (UI, docs, API). **owner** is an instance role; **admin** / **member** are roles inside each application |
| `/history/` | The **send history** (log of sent messages), today a tab of the settings dialog |

## Today

- `templaitor serve` (`src/service/`): users, sign-in (email code, passkeys, cookie sessions), multi-organization
  with roles per org `owner · admin · editor · viewer`, org SMTP, API keys, send queue and log.
- The system SMTP (sign-in codes, invitations) comes from `templaitor.server.yml` / env; without it the codes
  are printed to the console.
- The editor SPA is served for every `GET` that is not an API path; organization settings, members, SMTP,
  API keys, send log and account live in a dialog (`ServiceSettings.svelte`).
- There is no instance-wide role: anyone can create organizations when `signup: open`.

## Target

### Roles

| Role | Scope | Can |
| --- | --- | --- |
| **owner** | instance (exactly one) | everything: every application (as an implicit admin), create / delete applications, users, system SMTP, sign-up policy, transfer the ownership |
| **admin** | application | the app's settings, members and invitations, SMTP, API keys, send history, editing |
| **member** | application | editor (edit templates, versions), send history (read) |

Migration of existing memberships: `owner`, `admin` → **admin**; `editor`, `viewer` → **member**. Read-only
`viewer` disappears (if it is needed later, it comes back as an option on member).

Who creates applications: the owner (default). An instance setting allows any signed-in user to create one
(they become its admin), which keeps today's self-service behavior available.

### Setup mode

A service with **no owner** in the database starts in setup mode:

1. On start, it generates a **setup token** (random, 32 bytes, in memory, valid for 1 hour, renewed at every
   start while there is no owner) and prints it to the terminal together with the setup URL
   (`https://…/setup/`). Whoever can read the server's output (terminal, `docker logs`, `kubectl logs`) can
   claim the instance; nobody else can.
2. `/setup/` form: **token**, **owner email**, **SMTP** (host, port, TLS, user, password, from), prefilled from
   `templaitor.server.yml` / env when they define one.
3. `POST /setup/start`: checks the token (constant-time, rate-limited), checks the SMTP connection, and sends a
   **one-time code** to the email *through that SMTP*. Doing so proves the SMTP works and that the email is
   reachable. Nothing is stored yet; the draft lives in memory, bound to the token.
4. `POST /setup/verify`: checks the code (10 minutes, 5 attempts, as for sign-in). In one transaction it
   creates the user, marks them owner, and stores the SMTP as the **system SMTP** (password encrypted with
   `secret`, like app SMTPs). The token is consumed, the owner is signed in and redirected to the dashboard, and
   setup mode ends.

While in setup mode:
- The UI, sign-in and app routes answer with a redirect to `/setup/` (or `503 { setup: true }` for JSON).
- **`/v1/*` keeps working** with existing API keys, so upgrading an existing installation does not stop
  sending.
- `/healthz` reports `{ ok: true, setup: true }`.

System SMTP precedence: the one from `templaitor.server.yml` / env, if defined (it is managed outside the app
and shown read-only in `/admin/`), otherwise the one stored at setup (editable in `/admin/` by the owner).

Existing installations (with users, no owner): they start in setup mode as well. The token comes from the
terminal, so only the operator can claim the instance. The new owner may be an existing user (same email).

Non-interactive deployments (Helm, CI): optional `owner: ops@example.com` (env `TEMPLAITOR_OWNER`) skips the
form. The owner is created at start, and the system SMTP must then come from the config. Project mode's
`admins` become admins of the `project` application.

### Pages

The editor is already relative-URL-safe (it works under a sub-path since v0.1.7), so it moves to `/editor/`.
The rest is a new SPA, the **console**, which shares `src/shared` and the editor's components:

| Path | Who | Content |
| --- | --- | --- |
| `/setup/` | setup mode | the setup form (token · email · SMTP → code) |
| `/` | signed in | **dashboard**: active application (switcher), sends in the last 7 days (sent / queued / failed), recent failures, recently edited templates (links into the editor), shortcuts to the pages below |
| `/editor/` | admin, member | the current editor, for the active application |
| `/history/` | admin, member | send history: filters (status, template, recipient, dates), message detail (HTML / text preview, attempts, error), **retry** of a failed message (admin) |
| `/admin/` | admin (app) · owner (instance) | app: settings, members and invitations, SMTP, API keys, danger zone · instance (owner): applications, users, system SMTP, sign-up policy, who may create applications, transfer ownership |
| `/account/` | signed in | profile, passkeys, sessions |
| `/login/` | signed out | email code / passkey (today's `ServiceGate`) |

The settings dialog (`ServiceSettings.svelte`) is replaced by these pages; the editor's top bar links back to
the dashboard.

### Naming: applications

"Organization" becomes **application** for users: UI, docs, error messages, the console's paths and the JSON
API (`/apps`, `/apps/:id/members`, `…/smtp`, `…/keys`, `…/messages`). In the code and the database it is
renamed too (`apps`, `app_id`) through a migration, so the two vocabularies do not live side by side. The
old `/orgs/*` paths answer as deprecated aliases for one release (the console is the only known client).
Project mode's organization `project` becomes the application `project`. `/v1/*` (API keys) does not mention
organizations and does not change.

## Phases

1. **Owner and setup** — rename organizations to applications (migration, routes with `/orgs` aliases, UI
   texts); migration (`users.is_owner` with a unique partial index or `instance` table, an
   `instance_settings` table for the system SMTP and policies); setup token; `/setup/start` and
   `/setup/verify`; setup-mode guard; SMTP precedence; `owner` / `TEMPLAITOR_OWNER`; tests (fresh install,
   upgrade with users and API keys, wrong token, wrong code, SMTP failure, second setup attempt refused).
2. **Roles** — migration of memberships to admin / member; checks in `app.js` (`orgFor`, `editorRequest`,
   invitations, role changes); owner as implicit admin of every app; app-creation policy; ownership transfer;
   tests.
3. **Console and routing** — second Vite entry (`console/`), routing (`/editor/` for the editor, the console
   for the rest); `/login/`, `/setup/`, dashboard, `/account/`.
4. **`/history/` and `/admin/`** — move the dialog's tabs to pages; history filters, detail, retry
   (`POST /apps/:id/messages/:mid/retry`); instance admin for the owner; dashboard stats
   (`GET /apps/:id/stats`).
5. **Docs and release** — README (setup, roles, pages), `templaitor.server.example.yml`, Helm notes (the token is
   in the pod log), RECORD.

```mermaid
gantt
    title Instance owner, setup mode and dashboard
    dateFormat YYYY-MM-DD
    excludes weekends
    section Owner and setup
    Rename organizations to applications   :a0, 2026-12-10, 1d
    Migrations and instance settings       :a1, after a0, 1d
    Setup token, start and verify          :a2, after a1, 2d
    Setup-mode guard and SMTP precedence   :a3, after a2, 1d
    Setup page                             :a4, after a2, 1d
    Tests                                  :a5, after a3, 1d
    section Roles
    Memberships to admin and member        :b1, after a5, 1d
    Owner powers and ownership transfer    :b2, after b1, 1d
    section Console
    Console entry and routing              :c1, after b2, 2d
    Login, dashboard and account           :c2, after c1, 2d
    section History and admin
    History with filters, detail, retry    :d1, after c2, 2d
    Admin for app and instance             :d2, after c2, 3d
    section Release
    Docs, Helm notes and release           :e1, after d1 d2, 1d
```

## Risks and notes

- **Token in logs**: logs are often shipped elsewhere, so the token expires after an hour, can be used only
  once, and is useless once an owner exists.
- **Losing the owner** (their email is gone): `templaitor owner --email …` on the server (CLI with database
  access) hands the ownership over, which needs access to the machine just like setup does.
- **Viewer role removed**: apps that relied on read-only users lose that. Noted in the release notes.
- **Paths**: the editor moves from `/` to `/editor/`. Previews (`/preview/…`) and `/static/` stay where they
  are; old bookmarks to `/` land on the dashboard.
