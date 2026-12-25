<p align="center"><img src="assets/brand/logo.svg" width="112" alt="templaitor" /></p>

# templaitor

Generic **MJML → HTML/TXT with Jinja2** template editor, with a visual (WYSIWYG) editor, reusable
components and accessible PDF documents.

It started as the email engine of `doomus-rs` (`emails/_engine`) and generalizes it: any project with a
`templaitor.config.yml` can compile and edit its templates. The output is still Jinja2, ready to be
rendered at runtime (minijinja, Jinja2, Tera…).

```
template.mjml + template.yml (texts per language) ──► dist/<id>/<name>.<locale>.html
                                                  ──► dist/<id>/<name>.<locale>.txt
                                                  ──► dist/<id>/<name>.<locale>.subject.txt
                                                  ──► dist/<id>/<name>.<locale>.attachments.json (if any)
```

## Install

One line, interactive (install · update · reinstall · uninstall):

```bash
curl -fsSL https://jgermade.github.io/templaitor/setup.sh | sh
```

Or non-interactive: `curl -fsSL https://jgermade.github.io/templaitor/setup.sh | sh -s -- <action> [options]`.

| Method | What you get | Example |
|---|---|---|
| `binary` (default) | Self-contained bundle with its own Node.js (Linux/macOS, x64/arm64) in `<prefix>/lib/templaitor`, linked as `<prefix>/bin/templaitor` (`/usr/local` as root, `~/.local` otherwise) | `sh -s -- install` |
| `docker` | The hosted service (`templaitor serve`) as the `templaitor` container, data in the `templaitor-data` volume, config in `~/.config/templaitor/docker.env` (secret generated) | `sh -s -- install --method docker --port 3000` |
| `helm` | The hosted service on Kubernetes, chart `oci://ghcr.io/jgermade/charts/templaitor`; asks for the public domain and sets up the base URL and an ingress with TLS for it | `sh -s -- install --method helm --domain templaitor.example.com` |

Actions: `install` (does nothing if it is already installed) · `update` (only when there is a newer
release) · `reinstall` · `uninstall` (keeps data; `--purge` deletes the Docker volume / the Helm PVC and
Secret) · `status`. Options: `--version 0.2.0` (default: latest), `--prefix`, `--port`, `--namespace`,
`--values`, `-y` (no confirmations). Downloads are verified against the published SHA-256.

With Helm, `install` and `update` ask for the public domain (`--domain`; on `update` an empty answer keeps
the current one): it becomes `config.baseUrl` (`https://<domain>`) and an ingress for it. `--ingress-class`
picks the ingress class (default: the cluster's). Without a domain the service is reachable only inside the
cluster; a `--values` file replaces the question.

The script looks in the cluster (with `kubectl`) for a certificate for that domain, and proposes the first of:
a TLS secret of the namespace that covers it, Traefik's default certificate when it covers it, a cert-manager
ClusterIssuer, or a Traefik ACME resolver (the usual one in k3s). When there is none it asks, or stops if it
cannot ask. To choose it yourself:

| Option | Certificate |
|---|---|
| `--tls-issuer <name>` (or `--cluster-issuer`) | Issued by that cert-manager ClusterIssuer |
| `--tls-secret <name>` | That TLS secret of the namespace |
| `--tls-certresolver <name>` | Requested by Traefik with that ACME resolver |
| `--letsencrypt` (`--acme-email <email>`) | Let's Encrypt: installs cert-manager when missing and creates the ClusterIssuer `letsencrypt-prod`. The domain must reach the cluster on port 80 |
| `--no-tls` | None: TLS is terminated in front of the cluster |

To change the certificate of an installed release, run `update` with `--domain` (and one of these options).

Without the script:

```bash
# binary: every release has templaitor-<linux|darwin>-<x64|arm64>.tar.gz (+ .sha256)
curl -fsSL https://github.com/jgermade/templaitor/releases/latest/download/templaitor-linux-x64.tar.gz | tar -xz
./templaitor/bin/templaitor --help

# Docker (hosted service)
docker run -d --name templaitor -p 3000:3000 -v templaitor-data:/data \
  -e TEMPLAITOR_SECRET="$(openssl rand -hex 32)" -e TEMPLAITOR_BASE_URL=http://localhost:3000 \
  ghcr.io/jgermade/templaitor:latest

# Helm (hosted service)
helm install templaitor oci://ghcr.io/jgermade/charts/templaitor -n templaitor --create-namespace \
  --set config.baseUrl=https://templaitor.example.com --set ingress.enabled=true \
  --set 'ingress.hosts[0].host=templaitor.example.com' --set 'ingress.hosts[0].paths[0].path=/' \
  --set 'ingress.hosts[0].paths[0].pathType=Prefix'
```

The binary bundle covers the CLI, the local editor and `templaitor serve`; PDFs still need an engine on the
machine (`pip install weasyprint`, or a11y-pdf). The Docker image ships WeasyPrint and a11y-pdf (the release
binary pinned in the `Dockerfile` by version and SHA-256; the hosted service validates PDF/UA-1 with it). Helm chart values:
[`deploy/helm/templaitor/values.yaml`](deploy/helm/templaitor/values.yaml) — SQLite (default) runs one
replica with a `ReadWriteOnce` PVC; more replicas need `config.database.driver=postgres` and
`config.storage=db` (the chart refuses other combinations). `TEMPLAITOR_SECRET` is generated on install and
kept across upgrades; the PVC and the Secret survive `helm uninstall`.
Without `config.owner`, the service starts in **setup mode** and prints a setup token in the pod log (valid
for 1 hour; every restart prints a new one). `setup.sh` shows it in the terminal after `install`, `update`,
`reinstall` and `status` (when its output is not a terminal, only the command to read it, which the install
notes show too: `kubectl logs deploy/<release> | grep -A4 'has no owner'`); then open `/setup/`. Anyone who can read the
pod log can claim the instance, so claim it right after installing, or set `config.owner` (and
`config.smtp`) to skip the setup page.

## Quick start

```bash
make install           # (or `make i`) installs dependencies and builds the editor (dist/editor)
make up                # local development: editor + API on http://localhost:5180 (Mailpit under /mailpit/)
make down              # stops Mailpit
make test              # tests
make build             # builds the editor into dist/editor
```

`make up` opens `examples/demo` by default; for another project: `make up PROJECT=path/to/project`.

**Local Mailpit**: when Docker is available, `make up` starts [Mailpit](https://mailpit.axllent.org/) with
`docker compose` (SMTP on `localhost:1025`). Its inbox is published under **`/mailpit/`** of the editor
itself (http://localhost:5180/mailpit/), so with `GATE=...` it is also reachable at
`https://<gate>/mailpit/`. The editor **mailpit ➤** button sends the template rendered with the demo data;
the notification and the ↗ icon in the top bar open **that email** in Mailpit (or the inbox if nothing has
been sent yet). Without Docker it starts anyway (with a warning); `make up MAILPIT=0` disables it and
`make down` stops it. Ports: `MAILPIT_SMTP_PORT` / `MAILPIT_WEB_PORT`.

To expose it publicly with [intergate](https://jgermade.github.io/intergate/):

```bash
make up GATE=templaitor.gate.example.com
```

It opens an SSH tunnel (`ssh -p 2222 -R templaitor:80:localhost:5180 gate.example.com`) that reconnects
on its own, and allows that host in Vite. Your SSH key must be authorized for the subdomain in the
intergate dashboard. The SSH port defaults to 2222; set it in the host itself
(`GATE=templaitor.gate.example.com:2223`) or with `GATE_SSH_PORT`. Specific key: `GATE_KEY=~/.ssh/intergate`.
⚠ The editor has no authentication and can write project files: restrict access to the subdomain in
intergate unless you want it to be public.
Without `make`: `npm run dev` (development, :5180), `npm run editor` (prebuilt editor, :3333) and `npm run compile`.

In another project:

```bash
npx templaitor editor --cwd path/to/project     # visual editor
npx templaitor compile --cwd path/to/project    # compile (--watch, --strict, --syntax django, --out-dir)
npx templaitor new group/name --layout base.layout.mjml
```

### This repository's templates

The repository root is a templaitor project too (`templaitor.config.yml` + `templates/`, starting as a copy of
the demo): **those are the templates it deploys** (the Docker image and the Helm chart serve them in project
mode) and the ones the **npm package** ships. `make up` opens them; `examples/demo` stays as the starter of
new applications in the hosted service.

### Use it as a library (the engine of another project)

```bash
npm install templaitor
```

```js
import { createEngine } from 'templaitor'

const engine = createEngine()                         // the templates shipped in the package
// const engine = createEngine({ cwd: './emails' })   // or a templaitor project of your own

engine.templates()                                    // [{ id, format: 'email' | 'pdf', langs }]
const msg = await engine.render('orders/order-confirmation', {
  lang: 'es',                                         // key, locale (es-ES) or its language
  data: { first_name: 'Ada', order_id: 'A-1042' },
  version: 'v3',                                      // optional: the template as it was at a version
})
// msg → { subject, html, text, locale, version, attachments: [{ filename, … }], warnings }
const files = await engine.attachments(msg)           // [{ filename, content: Buffer, contentType }]
await mailer.sendMail({ to, subject: msg.subject, html: msg.html, text: msg.text, attachments: files })

const { pdf } = await engine.pdf('documents/invoice', { lang: 'en', data })   // Buffer (PDF/UA-1 with WeasyPrint)
const jinja = await engine.compile('orders/order-confirmation', { lang: 'en' }) // Jinja2 output, no data
const django = await engine.compile('orders/order-confirmation', { lang: 'en', syntax: 'django' }) // Django output
await engine.schema('orders/order-confirmation')      // its data contract as JSON Schema (render() checks it: 422)
await engine.versions('orders/order-confirmation')    // [{ number, rev, message, author, date }]
```

Everything runs in-process (no server). PDFs need one of the PDF engines installed (see *PDF documents*). The
version history travels inside the package (`.templaitor/versions.json`, exported from git by `prepack`).
Lower-level pieces (`loadProject`, `compileSource`, `renderMessage`, `createHandler`…) are exported too, and
`templaitor/engine/<module>` reaches any engine module.


# Project Specs

## Project layout

```
templaitor.config.yml
templates/
  _layouts/base.layout.mjml        # layouts with $content
  _components/footer/              # reusable components: $import(_components/footer)
    footer.mjml · footer.yml · footer.json5
  _shared/links.yml                # URLs for $link{...}
  _shared/logo.svg                 # static files (served at /static/ by the editor)
  customers/email-verification/
    email-verification.mjml        # template (optional frontmatter: layout)
    email-verification.yml         # subject + messages per language
    email-verification.json5       # demo data for the preview
dist/                              # compiled output
```

Folders starting with `_` are not templates. A template is a folder `x/` containing `x.mjml`.

## `templaitor.config.yml`

```yaml
name: My project
templates: templates     # templates root
outDir: dist
layouts: _layouts        # relative to templates
partials: _partials
components: _components  # reusable components
previewLayout: base.layout.mjml   # <mj-head> used to preview components (default: the first layout)
links: _shared/links.yml
static: _shared
locales:                 # language key in the .yml → locale ($lang and file names)
  es: es-ES
  en: en-US
output:
  text: true             # writes .txt
  subject: true          # writes .subject.txt
  syntax: jinja2         # jinja2 (default) or django: syntax of the compiled output (see below)
  django:                # (django) the backend's own filters, so they are kept without a warning
    filters: [money]     #   or a map, Jinja2 name → Django name: { money: currency }
    load: [shop_tags]    #   libraries that define them: {% load shop_tags %} where they are used
pdf:
  engine: auto           # weasyprint · prince · a11y-pdf · chromium · auto
  validator: auto        # PDF/UA validator: a11y-pdf · verapdf · auto (a11y-pdf if installed)
  # fontHosts: [fonts.googleapis.com, fonts.gstatic.com]  # web fonts embedded for a11y-pdf (default; none: off)
smtp:                    # optional: editor "Send" button (e.g. Mailpit)
  host: localhost
  port: 1025
  from: noreply@example.com
  label: mailpit         # send button label
  web: /mailpit/         # web inbox (linked after sending; relative to the editor)
```

## `$` commands (compile time) and Jinja2 (runtime)

| Command | Description |
|---|---|
| `$import( path, key="value", … )` | Includes a partial or component (relative to `templates/`; `_components/x` = `_components/x/x.mjml`), with optional parameters |
| `$param.name` | (inside a component) the instance's parameter value or its default |
| `$lang` / `$country` | Current locale (`es-ES`) / country (`ES`) |
| `$if( expr ) … $else … $end` | Compile-time conditional (JS expression) |
| `$t('key')` | Text from `messages.<language>.key` (nested keys `a.b` supported) |
| `$link{ name, label: …, title: … }` | `<a>` with the URL from `links.yml` |

Resolution is recursive (a `$t` may contain other commands). Everything Jinja2 (`{{ }}`, `{% %}`,
`{# #}`) is protected from the MJML compiler and reaches the HTML, TXT and subject intact.
For Jinja2 blocks between sections use `<mj-raw>{% if … %}</mj-raw>`.

### Output syntax: Jinja2 or Django

Templates are always written (and previewed) in Jinja2. The compiled output can be exported in **Jinja2**
(default; minijinja, Jinja2, Tera…) or in the **Django template language**, to choose:

- `output.syntax: django` in `templaitor.config.yml` (the project default);
- `templaitor compile --syntax django [--out-dir dist/django]` (one run per syntax to keep both);
- `engine.compile(id, { syntax: 'django' })` / `engine.build({ syntax: 'django' })` in the library;
- in the editor, **Code › Output** shows the compiled HTML / text / subject with a *Jinja2 · Django* choice,
  which **Compile** also uses.

The translation (`src/shared/django.js`, exported as `jinjaToDjango`) covers what Django can express:
`a['b']` / `a[0]` → `a.b` / `a.0`, `x.items()` → `x.items`, filters (`default('x')` → `default:"x"`, `round(2)` →
`floatformat:2`, `truncate(n)` → `truncatechars:n`, `join`, `capitalize` → `capfirst`, `upper`, `length`…),
`true`/`none` → `True`/`None`, `is defined` / `is none` / `is divisibleby`, `{% for %}` with `{% else %}` →
`{% empty %}`, `| reverse` → `reversed`, `loop.index` → `forloop.counter`, `{% raw %}` → `{% verbatim %}`,
`{% with %}`, `{% autoescape %}`, multi-line comments and whitespace control. Also:

- **Parentheses** in conditions (Django has none) are rewritten away with the same meaning:
  `(a or b) and c` → `a and c or b and c`, `not (a or b)` → `not a and not b`, `not (a == b)` → `not a == b`
  (up to 12 terms once rewritten).
- **`{% set x = value %}`** → `{% with x=value %}` … `{% endwith %}`, closed where its block or branch ends (end
  of the output at top level, `{% endfor %}`/`{% empty %}` in a loop). A `set` inside an `{% if %}` is only
  visible until the end of that branch in Django: a warning says so.
- **Your backend's filters**: list them in `output.django.filters` (and their libraries in `output.django.load`)
  to keep or rename them without a warning; they also replace a Jinja2 built-in of the same name (a Django
  `trim` of your own, for example).

- **Macros**: definitions are removed and each call `{{ badge(user.name, color='red') }}` is replaced by the
  macro's body inside `{% with text=user.name color="red" %}` (defaults filled in, missing arguments empty;
  macros calling macros too). `caller()`, `*varargs` / `**kwargs` and imported macros stay unsupported.
- `loop.length` → `<the loop's iterable>|length`; `{{ loop.cycle('odd', 'even') }}` → `{% cycle "odd" "even" %}`.

What Django still cannot express (arithmetic, `~`, inline `if`, block `{% set %}…{% endset %}`, `caller()`,
comparisons of conditions, filters with no equivalent such as `replace`) is kept as written and reported as a
`Django:` warning; filters that are not Jinja2 built-ins and are not listed are kept by name, with a warning.

## Reusable components

A component is a folder `_components/<name>/` with `<name>.mjml` (an MJML fragment), `<name>.yml`
(`messages` per language) and `<name>.json5` (demo data). It is used with `$import(_components/<name>)`
in templates, layouts or other components.

- Its `$t` texts resolve with its own `.yml`; the template can **override** any key in its own.
- In the editor: the **Components** panel inserts them, shows how many templates use them and creates
  them; on the canvas every instance is selected as one block (◆) and **double-clicking** edits the
  component with the same WYSIWYG (with "← back" to the template). Changes apply to every template.
- **Parameters**: declared in the component frontmatter and used as `$param.name` in texts, buttons or
  attributes. Each instance sets them (or uses the default value):

  ```
  ---
  params:
    url: { type: text, label: Link, default: "#" }
    color: { type: color, label: Color, default: "#4F46E5" }
    align: { type: select, options: [left, center, right], default: center }
    label: $t('cta')          # short form: just the default value
    logo: { type: image, default: "{{ assets_url }}/logo.svg" }
    show_note: { type: boolean, default: false }
  ---
  <mj-section>
    <mj-column>
      <mj-button href="$param.url" background-color="$param.color" align="$param.align">$param.label</mj-button>
      $if($param.show_note)
      <mj-text>…</mj-text>
      $end
    </mj-column>
  </mj-section>
  ```

  ```
  $import(_components/cta-button, url="{{ app_url }}/verify?token={{ token }}", label="$t('cta')", color="#047857")
  ```

  Types: `text`, `color`, `select` (with `options`), `image` (a URL; in the editor: thumbnail, gallery of
  the `static` images and file upload, inserted as `{{ assets_url }}/file`, configurable with `assetsUrl`)
  and `boolean` (`true`/`false`, for `$if($param.x) … $end`; evaluated at compile time, so use
  `{% if %}` for runtime conditions).

  Values (in double or single quotes) accept Jinja2 and `$` commands. In the editor, the inspector of an
  instance shows a form with the declared parameters, and when editing the component the **Parameters**
  panel declares them and inserts `$param.x` as a chip in texts.
- **Turn selection into a component**: moves the selected block and its texts to a new component.
- **Detach**: replaces an instance with a copy editable only in that template.

## PDF documents

A template is a PDF document when its frontmatter has `format: pdf`. It uses the same things as emails
(MJML, `$t`, components, layouts and the WYSIWYG) plus page options:

```
---
format: pdf
layout: document.layout.mjml      # document layout: <mj-body width="680px"> (A4 with 15 mm margins)
pdf:
  engine: weasyprint              # optional: weasyprint · prince · a11y-pdf · chromium · auto
  size: A4                        # A4 · A5 · A3 · Letter · Legal
  orientation: portrait           # portrait · landscape
  margin: 15mm                    # or { top, right, bottom, left }
  header: ""                      # {page} {pages} {title}
  footer: "{page} / {pages}"
  pdfa: 3b                        # optional: PDF/A (archiving) too: 2a · 2b · 2u · 3a · 3b · 3u
  fillable: true                  # optional: form fields can be filled in
  attachments:                    # optional: files embedded in the PDF, from the `static` directory
    - { file: data.csv, description: The figures of the table }
---
```

Not every engine writes the last three. With `auto`, templaitor takes the first installed engine that writes all
the document asks for; an engine chosen by name that cannot is an error, so nothing is lost in silence:

| | WeasyPrint | Prince | a11y-pdf (≥ 0.3.0) | Chromium |
|---|---|---|---|---|
| `attachments` | ✓ | ✕ | ✓ | ✕ |
| `pdfa` | ✕ | ✕ | ✓ | ✕ |
| `fillable` | ✕ | ✕ | ✓ | ✕ |

(What templaitor supports with each engine, always together with PDF/UA-1.) `pdfa` is written as well as PDF/UA-1;
a document that cannot be PDF/A is an error with the reasons, and only the `3` levels allow attachments. Without
`fillable`, form fields are drawn with their values. An attached file that does not exist is a warning.

- `templaitor compile` writes `<name>.<locale>.html` (Jinja2 — or Django — + `@page` paged-media CSS) and
  `<name>.<locale>.pdf.json` (engine, page and per-engine options, for the engines that can write the document) so the backend can render the PDF with
  its data at runtime. `compile --pdf` adds `<name>.<locale>.sample.pdf` with the demo data and
  `compile --validate` also validates them (a11y-pdf or veraPDF, see *Validation*).
- `templaitor pdf group/name [--lang es] [--data data.json5] [-o out.pdf] [--engine weasyprint] [--validate]`
- `templaitor validate file.pdf [--flavour ua1] [--validator a11y-pdf|verapdf]` validates any PDF;
  `templaitor engines` lists the installed engines and validators.
- In the editor: **PDF** view (the real PDF, re-rendered on edit, with an engine selector, download and a
  **Validate PDF/UA** button, with an *a11y-pdf · veraPDF* choice when both are installed), format and page options under "Template", a "Page break" block and
  the subject used as the document **title**.

### Rendering engines

The PDF HTML is the same for every engine: it uses standard paged-media CSS (`@page` with header and footer
in margin boxes, MJML columns outside `@media`). Choose it with `pdf.engine` in `templaitor.config.yml` or
in the template frontmatter (`auto` = the first installed one, in this order):

| Engine | PDF/UA-1 (veraPDF) | License | Install |
|---|---|---|---|
| **WeasyPrint** (recommended) | ✓ compliant (106 rules ✓, 0 ✕) | Free (BSD) | `pip install weasyprint` (≥ 58) |
| **Prince** | produces PDF/UA-1 (`--pdf-profile=PDF/UA-1`); not tested here | Commercial | princexml.com |
| **a11y-pdf** | ✓ compliant (106 rules ✓, 0 ✕) | Free (MIT) | `cargo install --git https://github.com/jgermade/a11y-pdf a11y-pdf-cli` (≥ 0.1.0; PDF/A, forms and attachments: ≥ 0.3.0), or `TEMPLAITOR_A11Y_PDF=/path/to/a11y-pdf` |
| **Chromium** (Playwright) | ✕ not compliant (4 rules: XMP metadata, untagged content, links) | Free | `npm i -D playwright && npx playwright install chromium` |

Results of validating the demo invoice with veraPDF 1.30 (PDF/UA-1 profile). **Since meeting the
accessibility regulations is the priority, WeasyPrint is the recommended engine**: free and compliant.
Prince is the commercial reference alternative. a11y-pdf is our own renderer (one static binary, no
Python): it writes PDF/UA-1 only when the document has no accessibility errors and reports what it could not
load (fonts, images, style sheets) as render warnings. If it leaves out text of the document, the render fails and
says which, instead of giving an incomplete PDF (since a11y-pdf 0.4.0). Chromium tags the PDF (structure, language, bookmarks) but
does not reach PDF/UA-1: use it only for quick previews or when no other engine is available.

**Web fonts.** a11y-pdf never fetches network URLs, and the hosted service's sandbox lets no engine fetch them.
For those, templaitor downloads the web-font style sheets the document links (`<link rel="stylesheet">` or
`@import`, as `<mj-font>` writes them) from the hosts in `pdf.fontHosts` (Google Fonts by default:
`fonts.googleapis.com` and `fonts.gstatic.com`) and embeds them, fonts included as `data:` URLs, before
rendering. Only https, only those exact hosts, no redirects, with size and time limits; downloads are kept in
memory. Google Fonts serves TrueType to templaitor (a11y-pdf reads WOFF and WOFF2 too since 0.1.1).
What cannot be downloaded is reported as a render warning and the engine falls back (a11y-pdf: its bundled
Noto fonts). `pdf.fontHosts: none` turns it off. Behind an HTTP proxy, run Node with `NODE_USE_ENV_PROXY=1`.

### Validation: a11y-pdf or veraPDF

Two validators, with the same report (failing rules with their ISO 14289-1 clause and an explanation):

| Validator | Checks | Runs as | Install |
|---|---|---|---|
| **[a11y-pdf](https://github.com/jgermade/a11y-pdf)** | PDF/UA-1: the rules of the veraPDF profile plus two that PAC checks; results agree with PAC. Since 0.3.0, PDF/UA-2 (`--flavour ua2`) | one native binary | `cargo install --git https://github.com/jgermade/a11y-pdf a11y-pdf-cli` (or `TEMPLAITOR_A11Y_PDF=/path`) |
| **[veraPDF](https://verapdf.org)** | PDF/UA-1, PDF/UA-2 and PDF/A (`--flavour 2b`…) | Java, or Docker with the official image | `verapdf` in the PATH (or `TEMPLAITOR_VERAPDF=/path`), or `make verapdf` (Docker) |

Choose with `pdf.validator: auto | a11y-pdf | verapdf` in `templaitor.config.yml`, `--validator` in the CLI,
or `TEMPLAITOR_PDF_VALIDATOR`. `auto` uses a11y-pdf for PDF/UA when it is installed (no Java or Docker),
otherwise veraPDF; PDF/A profiles always use veraPDF. a11y-pdf's *needs-review* results (human judgment,
such as the quality of alternative text) are listed apart and do not fail the validation. The demo invoice
rendered with WeasyPrint passes with both; with Chromium both report it as not PDF/UA-1.
`make pdf-tools` checks engines and validators.

## Data contract

A template declares the data it expects in its frontmatter, `data:` (the `.yml` keeps only translations):

```yaml
---
layout: base.layout.mjml
data:
  first_name: { type: string, required: true, description: Recipient's first name }
  items:
    type: list
    required: true
    of: { qty: number, name: string, price: string }
  tracking_url: { type: url, description: "Tracking page; without it, no tracking button" }
  invoice: { number: string, date: string }      # an object: its fields
---
```

Types: `string` · `number` · `boolean` · `date` · `url` · `email` · `list` (`of`: a type or fields) · `object`.
(In `{ … }` quote values that contain commas.)

Rules (optional, per field): `enum: [free, pro]` (allowed values) · `min` / `max` — the value of a number, the
length of a string / url / email, the number of items of a list, the earliest / latest date — · `pattern` (a
regular expression for strings), e.g. `order_id: { type: string, required: true, pattern: "^A-\\d+$" }`.

- **Editor** (Design view, *Data*): the fields with their type, *required* and description, nested fields for
  lists and objects, "not used" marks, the variables used but not declared (one click declares them), and
  *Generate from demo data* for templates without a contract. The demo data (Preview / PDF) is an example
  that must fulfil it. Variable suggestions in the inspector come from the contract.
- **Warnings**: a variable used but not declared, a field declared but not used, demo data that does not match.
- **Send API and library**: `/v1/send`, `/v1/render`, `engine.render()` and `engine.pdf()` reject data that
  does not match with **422** and the list of errors (`details: [{ path, message }]`) — also for the documents
  an email attaches (their `context` object plus the email's top-level plain values). Nothing is queued.
- **Export**: compiling writes `<name>.schema.json` (JSON Schema 2020-12) next to the output; also
  `engine.schema(id)` and `GET /v1/schema?template=` — for validating or generating types in the backend.
- **TypeScript**: `templaitor types [--out templates.d.ts]` (also written by a full `compile`, and
  `engine.types()`) declares `export interface <Name>Data` per template (enums as unions, optional fields with
  `?`, descriptions and rules as comments) and `TemplateData` (id → data). The npm package ships the types of
  its own templates, so `engine.render('orders/order-confirmation', { data })` is type-checked; for your own
  project: `createEngine<TemplateData>({ cwd })` with the types you generated.
- **Attached documents**: the editor also checks what each attached PDF would receive from the demo data in a
  real send (its `context` object + the email's plain values) against the document's contract.

## Email attachments

An email lists its attachments in the frontmatter. They can be **local** (a PDF template of the project,
rendered in the same language as the email) or **remote** (a URL):

```
---
layout: base.layout.mjml
attachments:
  - template: documents/invoice                      # local PDF template
    filename: "$t('invoice_file')"                   # optional (default: invoice.pdf)
    context: invoice                                 # optional: email variable used as the document's data
  - url: "https://example.com/terms-$lang.pdf"       # remote file
    filename: terms.pdf                              # optional (default: last segment of the URL)
  - documents/delivery-note                          # short forms: template id…
  - https://example.com/catalogue.pdf                # …or URL
---
```

- `$lang`, `$t()` and `$link{}` are resolved at compile time in `url` and `filename`; Jinja2 (`{{ }}`) is
  kept and rendered at runtime with the email's data.
- A local attachment is rendered with the locale of the email. If the document has no texts in that
  language it falls back to its first language (with a warning). Without `context`, the document is
  rendered with the whole email context; with `context: invoice`, with the email's `invoice` variable.
- `templaitor compile` writes `<name>.<locale>.attachments.json` for the backend: local entries point to the
  compiled document (`html`, `options` → its `.pdf.json`, relative to `outDir`) and remote ones carry the `url`.
- In the editor: **Attachments** under "Template" (add a local PDF or a remote file, file name, context),
  📎 chips in the subject bar to open each attachment rendered with the demo data, and **Send a test**
  attaches them (local PDFs rendered with the engine, remote files downloaded).
- Accessibility: local PDFs are rendered as PDF/UA-1 like any other document; remote files are not checked.

## Accessibility

Emails and PDFs are checked against **WCAG 2.1 AA / EN 301 549** (the standard required by the European
Accessibility Act) and PDFs are produced **tagged (PDF/UA)**: heading structure, tables and text
alternatives, language, title and bookmarks.

Every compile and preview checks: language (`lang`), title, heading structure, image text alternatives,
links without text or with vague text, data tables (`<th scope>`), color contrast (4.5:1, 3:1 for large
text) and minimum text size.

- In the editor, the **♿** indicator in the subject bar summarizes the status, and the **Preview** (and
  the PDF view) shows the full report: criterion by criterion, how to fix each issue, the heading outline,
  the inventory of images and links and every contrast pair.
- Texts have **Semantics** (Paragraph / Heading 1–3) in the inspector: it wraps the content in an `<hN>`
  that inherits the `mj-text` style, so adding structure does not change the design.
- `templaitor compile` prints the issues (`a11y-error` / `a11y-warn`) and fails with `--strict` if there are any.
- It is an automated check: also review the reading order and that the texts make sense.

## Layouts

A layout (`_layouts/<name>.mjml`) is a full MJML document with `$content` where each template goes (a
template picks it with `layout: <name>.mjml` in its frontmatter). In the editor they are opened from the
picker (**Layouts** section) or with ✎ next to the template's layout selector, and edited with the same
WYSIWYG: `$content` shows as a dashed slot that can be moved in "Structure". A layout has no texts or data
of its own, so the preview uses those of the first template using it (not saved with the layout) and its
`$t` texts are shown but not editable there. New layouts can be created and unused ones deleted.

A layout declares what it is for in its frontmatter — `format: email` or `format: pdf` (removed when the layout
is applied). The editor only offers a template the layouts of its format (switching a template to PDF also
switches it to a PDF layout), new layouts are created for emails or PDF documents, and compiling an email on a
PDF layout (or the other way round) gives a warning. A layout without `format:` is offered to both.

## Visual editor

- **Design**: the canvas is the real HTML compiled by MJML. Click to select a block; type directly into
  texts and buttons. When the content is `$t('key')`, what you type goes to the `.yml` of the active
  language. Jinja2 variables and `$` commands show as non-editable *chips*; typing `{{ variable }}`
  creates a new one.
- **Interface**: template path (click to search/open templates, components and layouts), language flags,
  SMTP send button (e.g. *mailpit*) and a ↗ icon that opens Mailpit (the last sent email); in the subject
  bar, open the preview in a new tab and the `text` toggle. On the left, demo data (JSON5) and collapsible
  sections: Messages, Components, Blocks, Structure and Template. The inspector appears when a block is
  selected.
- **Right panel** (always there in Design): the **inspector** of the selected block, or — with nothing
  selected (Esc) — the **Add** library: **Blocks** and **Components**, dragged to the canvas (a line shows
  where they land: before, after or inside a block; a block is wrapped in a column/section where it needs
  one) or to the Structure tree. A click adds a block at the end; a component is added **only by dragging
  it** (keyboard alternative: focus it and press Enter).
- **Structure**: block tree with drag and drop (validates where each component may go), move up/down,
  duplicate and delete. **Blocks**: palette of MJML components; new texts and buttons are translatable in
  every language from the start.
- **Inspector**: component attributes, translations in every language, key renaming, insertion of variables
  (from the demo data) and links.
- **Display** (in the inspector of any block): **Show only if** (a Jinja2 condition, e.g. `tracking_url`) and
  **Repeat for each** (`item` in `items`, suggested from the demo data's lists). They are stored as
  `<mj-raw>{% if … %}</mj-raw>` / `{% for … %}` markers right around the block, so the output is plain Jinja2;
  the editor treats the block and its markers as one unit (moving, duplicating or deleting it keeps them
  together, and they are hidden from the Structure tree, which shows them as badges). On the design canvas
  the logic is not evaluated — the block is always there, with floating tabs `? condition` / `↻ item in items`
  at its top-left —; the Preview applies it with the demo data.
- **Messages**: every key of the active language, add/remove keys and languages.
- **Preview / text**: rendered with the demo data (nunjucks, Jinja2 compatible) and the TXT version.
  The preview also opens in a new tab at a real URL, `/preview/<template>?lang=es` (`&version=v3` for a
  version, `&kind=component|layout`), which can be reloaded, bookmarked and shared (in the hosted service,
  with members of the application). It shows the saved files, so unsaved changes are saved first.
- **Code**: `.mjml`, `.yml`, `.json5`, layouts, partials and `links.yml` with a live preview.
- **Versions** (top bar): save the current state of a template, component or layout as a **version** with a
  description, browse its versions (number, description, author, date), **compare** one with the draft or
  **restore** it into the draft (unsaved, so Undo reverts it and Save keeps it). Locally a version is a
  **git commit** of the document's own files (`.mjml`/`.yml`/`.json5`) — other changes you have staged are
  left alone, and commits made from the terminal show up as versions too. A project that is not in a
  repository gets a **Create a git repository** button (`git init`, a `.gitignore` for the compiled output
  and a first version of every document). In the hosted service: git commits in the application's folder
  (`fs` storage, author = the signed-in user) or rows in the database (`db` storage).
- **Compare**: the current draft (B) against a base (A) — the **saved files**, a **version** of the
  document, or **another template** (component, layout). Each side has its own language (e.g. `es` ↔ `en`) and its
  own demo data (or the same data for both).
  - *Visual*: **side by side** (one scroll), **overlay** (opacity of B), **difference** (identical pixels
    are black, changes show in color) and **swipe**; desktop or mobile width.
  - *Code*: line diff of MJML, texts, demo data, the rendered text and the compiled HTML (Jinja2 kept),
    with the number of changed blocks per tab. The draft side is editable and **⇥ copies a chunk from A**
    into it (e.g. restore a text from the last commit).
  - A summary of what changed: subject, accessibility result, HTML size and attachments.
- Undo/redo, `Ctrl+S`, mobile view, compile and SMTP test sending. Dialogs are `<dialog>` modals.

Visual edits rewrite the MJML with a normalized format (2-space indentation).

## Brand

`assets/brand/`: `logo.svg` (color), `logo-mono.svg` (single ink, print), `favicon.svg` (simplified for
16–48 px) and PNG exports (`logo-128/256/512.png`, `favicon-32.png`, `logo-mono-256.png`). The SVGs only
use paths and linear gradients (no filters, masks or fonts), so they embed as vectors in PDFs; in emails
use the PNGs (Gmail/Outlook do not display SVG).

## Hosted service

templaitor can also run on a server as a multi-user service: `templaitor serve` (Node ≥ 22.13). The local
tools do not change: `templaitor editor`, `make up` and `compile` keep working as before (Node ≥ 20, no login).

- **Setup and owner**: a service with no **owner** starts in **setup mode**. It prints a setup token (valid
  for 1 hour; each start issues a new one) and `/setup/` asks for that token, the owner's email and the system
  SMTP (the service's own emails: sign-in codes, invitations). A code is sent to that email *through that SMTP*,
  which proves both; once it is verified, the owner is created, the SMTP is stored (password encrypted) and
  the owner is signed in. Until then only `/setup/`, `/healthz` and the send API (`/v1/*`, so an upgraded
  installation keeps sending) answer. Without a browser (Helm, CI): `owner: ops@example.com` /
  `TEMPLAITOR_OWNER`. An `smtp` in `templaitor.server.yml` / env is used instead of the stored one.
- **Login** without passwords: a 6-digit **code by email** (10 min, 5 attempts) or a **passkey** (WebAuthn),
  listed in password managers as `templaitor:<email>` (the prefix is `appName`). `/account/` lists
  them with their provider, the browser and system that created them, and whether they are synced.
  Sessions are `HttpOnly` cookies; cross-site writes are rejected.
- **Roles**: the **owner** of the instance (exactly one) administers every application, decides who creates
  applications (the owner, by default, or anyone signed in) and can hand the ownership over (also from the
  server: `templaitor owner --email …`). Inside an application: `member` (edits templates, sends tests,
  reads the send history) · `admin` (also members, email services, bounces, API access, retries). Upgraded installations map `owner`/`admin`
  to `admin` and `editor`/`viewer` to `member`.
- **Applications** with members and invitations by email; `signup: invite` only lets invited emails in (the
  owner can change it in `/admin/`). A new application starts blank or from the demo project.
  Applications were called *organizations* before: `/orgs/*` still answers as a deprecated alias of `/apps/*`.
- **API access**: API keys (`Bearer tpl_…`, full access) or **API clients with `private_key_jwt`**
  (RFC 7523): the client keeps its private key and registers only the public one (PEM/JWK, or a `jwks_uri`).
  It signs a short JWT, exchanges it at `POST /oauth/token` (client credentials) for a 15-minute access token
  (`Bearer tplat_…`) limited to its scopes (`send`, `render`, `read`). Assertions are single-use (`jti`), `aud`
  is the token endpoint, `none` and HMAC are refused; discovery at `/.well-known/oauth-authorization-server`.
- **Console and editor**: the service's pages are a console, with an application switcher in its header:
  - `/`: the dashboard (the active application's sends in the last 7 days and its recent failures, your
    applications, a new one).
  - `/history/`: the **send history**, with filters (status, template, recipient, dates) kept in the URL, each
    message's detail (HTML / text preview, attempts, error) and **retry** of a failed message (admins).
  - `/admin/`: the application (name, members and invitations, email services, API keys and clients) and, for the owner,
    the instance (applications, users, shared email services, system SMTP, who signs in and who creates applications, ownership).
  - `/login/` (sign in; `?next=` comes back), `/account/` (name and passkeys) and `/setup/`.

  The editor lives at **`/editor/`** and works on the active application's project; its top bar links to the
  history, the admin and the account. Old `/#…` editor links open `/editor/`.
- **Template storage** (configurable): `fs` — a project folder per application (`dataDir/apps/<slug>`; an
  installation from before the rename keeps its `dataDir/orgs`), or
  an existing folder such as a git checkout (`storage.projects`) — or `db` — the files live in the database
  and are materialized into a cache for the engine. **Template versions** follow the storage: with `fs`
  each application's folder is a git repository (created with the application; the image includes git)
  and versions are commits authored by the signed-in user; with `db` they are stored in the database.
- **Email services**: each application has a list of the SMTP servers it sends with (SES, Postmark, Mailgun, Brevo,
  your own server…; passwords are stored encrypted) and selects one; `POST /v1/send` can name another
  (`"service": "Marketing"`). The owner can also **share** services with every application, which use them without
  seeing the credentials. The **system SMTP** (sign-in codes, invitations) does not send the applications' emails
  unless the owner allows it, in `/admin/` → *System SMTP* or with `smtp.apps: true` / `TEMPLAITOR_SMTP_APPS=true`.
- **Sending service** with a persistent **queue** with retries (30 s → 6 h, 6 attempts) and a
  **send history** (the HTML, text and attachments of sent messages are purged after `send.retentionDays`,
  30 by default; the metadata stays):

```bash
# hosted template + data (rendered in the requested language, with its attachments)
curl https://templaitor.example.com/v1/send -H "Authorization: Bearer tpl_…" -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-A-1042" \
  -d '{"template": "orders/order-confirmation", "lang": "es", "to": "ada@example.com", "data": {"order_id": "A-1042"}}'
# the same template pinned to a version (v3 of orders/order-confirmation; "latest" = newest version)
curl https://templaitor.example.com/v1/send -H "Authorization: Bearer tpl_…" -H "Content-Type: application/json" \
  -d '{"template": "orders/order-confirmation", "version": "v3", "lang": "es", "to": "ada@example.com", "data": {"order_id": "A-1042"}}'
# raw HTML (your own rendering)
curl https://templaitor.example.com/v1/send -H "Authorization: Bearer tpl_…" -H "Content-Type: application/json" \
  -d '{"to": ["ada@example.com"], "subject": "Hi", "html": "<p>Hello</p>",
       "attachments": [{"filename": "a.pdf", "content": "<base64>"}, {"filename": "terms.pdf", "url": "https://…"}]}'
```

| Endpoint | |
|---|---|
| `POST /v1/send` | `template` + `lang` + `data` (+ `version`: `3` · `"v3"` · `"latest"` · a revision / version id — sends the template **as it was at that version**; without it, the current files) (hosted) or `subject` + `html` (+ `text`) (raw); `to`/`cc`/`bcc`, `replyTo`, `from` (same domain as the email service's), `service` (name or id of the email service); `Idempotency-Key` header → `202 { id, status: "queued" }` |
| `POST /v1/render` | same body, returns `{ subject, html, text, attachments, version }` without sending |
| `GET /v1/schema?template=` | the template's data contract as JSON Schema (what `data` must fulfil; otherwise `/v1/send` answers 422) |
| `GET /v1/versions?template=` | versions of a hosted template: `{ number, rev, short, message, author, date }`, newest first |
| `GET /v1/messages/:id` | `queued` · `sending` · `sent` · `bounced` · `failed`, attempts, last error, `bounces` (recipients that did not get it), `version` used (`{ number, rev, short }` or `null`) |
| `GET /v1/templates` | the application's templates and languages |
| `POST /v1/bounces` | a bounce told by the provider's webhook: `{ messageId \| smtpMessageId, recipient, status, reason }`, or `{ raw }` with the whole notification |
| `GET /v1/suppressions` · `DELETE /v1/suppressions/:address` | addresses blocked because they bounced, and allowing one again |

**Bounces**: many emails fail after the SMTP server has accepted them, and the recipient's server sends a notice
(a *delivery status notification*, RFC 3464) to the envelope sender. In `/admin/` → *Bounces*, give the application
a mailbox for them: its address, which becomes the envelope sender, and its IMAP server. templaitor reads it every
5 minutes (`send.bounceCheckMinutes`), opens it read-only and downloads only the notices.

- The message becomes `bounced` in the send history, with the reason for each recipient. Recipients that the SMTP
  server refuses while sending count too, without any mailbox.
- An address that does not exist or is disabled (`5.1.1`, `5.1.2`, `5.1.3`, `5.1.6`, `5.1.10`, `5.2.1`) is **blocked**: the
  send API leaves it out (`warnings`), and answers 422 when nobody is left in `to`. An admin allows it again
  in the same page. A full mailbox or a spam rejection does not block the address.
- A notice only counts when it quotes the id of a message of the application and one of its recipients, so a forged
  one cannot block an address.
- Some providers (SES, Postmark, Mailgun…) set the envelope sender themselves and tell the bounces with a webhook:
  adapt it to `POST /v1/bounces`. Provider formats are not read directly.

**API clients with `private_key_jwt`**: an API key is a shared secret: whoever reads it can send. An API
client keeps its private key, and templaitor stores only the public one. The client signs a short JWT with
its private key (a *client assertion*, RFC 7523) and exchanges it for a 15-minute access token:

1. Create a key pair. EC P-256 (ES256) is shown here; RSA ≥ 2048 (RS256, PS256) and Ed25519 (EdDSA) work too:

   ```bash
   openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt -out private.pem
   openssl ec -in private.pem -pubout -out public.pem
   ```

2. Register the client in `/admin/` → *API access* → *New API client*:
   - Give it a name and scopes: `send` (`/v1/send`), `render` (`/v1/render`) and `read` (templates, versions,
     schema, messages).
   - Give it its public key: paste `public.pem` (or a JWK), or give a `jwks_uri`. With a `jwks_uri`,
     templaitor fetches the keys from there, so the client rotates its keys without coming back here.
   - Copy its client ID (`tplc_…`). The same is available through the API: `POST /apps/:id/clients`.
3. Sign an assertion and post it to `/oauth/token`:
   - Claims: `iss` = `sub` = the client ID, `aud` = `https://<your templaitor>/oauth/token`, `exp` at most
     5 minutes ahead, and a unique `jti` (each assertion works once).
   - The header needs a `kid` only when the client has several keys. The `kid` is the JWK's own, or else its
     RFC 7638 thumbprint, as *API access* shows it.
4. Send with `Authorization: Bearer tplat_…` until the token expires, then get a new one.

Disabling the client, changing its scopes or its `jwks_uri`, or deleting it revokes its tokens at once.
Discovery: `GET /.well-known/oauth-authorization-server`.

```js
// npm install jose   (Node ≥ 18)
import fs from 'node:fs'
import { SignJWT, importPKCS8 } from 'jose'

const BASE = process.env.TEMPLAITOR_URL ?? 'https://templaitor.example.com'
const CLIENT_ID = process.env.TEMPLAITOR_CLIENT_ID ?? 'tplc_…'
const key = await importPKCS8(fs.readFileSync('private.pem', 'utf8'), 'ES256')

let cached = null // { token, until }: an access token lasts 15 minutes, reuse it
async function accessToken() {
  if (cached && Date.now() < cached.until) return cached.token
  const assertion = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256' }) // + kid when the client has several keys
    .setIssuer(CLIENT_ID).setSubject(CLIENT_ID)
    .setAudience(`${BASE}/oauth/token`)
    .setJti(crypto.randomUUID()) // single use
    .setIssuedAt().setExpirationTime('2m')
    .sign(key)
  const res = await fetch(`${BASE}/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: assertion,
      scope: 'send',
    }),
  })
  const body = await res.json()
  if (!res.ok) throw new Error(`${body.error}: ${body.error_description}`)
  cached = { token: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 }
  return cached.token
}

const res = await fetch(`${BASE}/v1/send`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ template: 'general/welcome', lang: 'en', to: 'ada@example.com', data: { name: 'Ada' } }),
})
console.log(res.status, await res.json()) // 202 { id, status: 'queued', … }
```

```python
# pip install "pyjwt[crypto]" requests
import os, time, uuid
import jwt, requests

BASE = os.environ.get("TEMPLAITOR_URL", "https://templaitor.example.com")
CLIENT_ID = os.environ.get("TEMPLAITOR_CLIENT_ID", "tplc_…")
with open("private.pem") as f:
    PRIVATE_KEY = f.read()

_cached = {"token": None, "until": 0}  # an access token lasts 15 minutes: reuse it

def access_token():
    if _cached["token"] and time.time() < _cached["until"]:
        return _cached["token"]
    now = int(time.time())
    assertion = jwt.encode(
        {"iss": CLIENT_ID, "sub": CLIENT_ID, "aud": f"{BASE}/oauth/token",
         "iat": now, "exp": now + 120, "jti": str(uuid.uuid4())},  # jti: single use
        PRIVATE_KEY, algorithm="ES256",  # headers={"kid": …} when the client has several keys
    )
    r = requests.post(f"{BASE}/oauth/token", data={
        "grant_type": "client_credentials",
        "client_assertion_type": "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
        "client_assertion": assertion,
        "scope": "send",
    })
    body = r.json()
    if not r.ok:
        raise RuntimeError(f"{body['error']}: {body.get('error_description')}")
    _cached.update(token=body["access_token"], until=time.time() + body["expires_in"] - 60)
    return _cached["token"]

r = requests.post(f"{BASE}/v1/send",
                  headers={"Authorization": f"Bearer {access_token()}"},
                  json={"template": "general/welcome", "lang": "en", "to": "ada@example.com", "data": {"name": "Ada"}})
print(r.status_code, r.json())  # 202 {'id': …, 'status': 'queued', …}
```

- **Security**: PDFs are rendered in a **sandbox** (only `data:` URLs and the project's static files load:
  no `file:///…` of the server, no network). Web fonts are downloaded by templaitor itself from the hosts of the
  service's `pdf.fontHosts` (`TEMPLAITOR_PDF_FONT_HOSTS`; Google Fonts by default, `none` turns it off) and
  embedded; a project's own `pdf.fontHosts` is ignored there. Remote attachments can only reach public hosts (SSRF guard
  checked at connection time); API keys, codes and session tokens are stored as HMAC hashes; per-app rate
  limit on sends.

**Run it**: `make serve` (local trial; codes are printed in the terminal) or with Docker:

```bash
cp deploy/.env.example deploy/.env      # TEMPLAITOR_SECRET, TEMPLAITOR_BASE_URL, system SMTP…
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

Put it behind a TLS reverse proxy (passkeys need HTTPS on the real domain). Configuration:
`templaitor.server.yml` (see `templaitor.server.example.yml`) or `TEMPLAITOR_*` environment variables. Back
up the data volume (SQLite database and application projects). Plan: [`ROADMAP/2026-11-21/hosted-service.md`](ROADMAP/2026-11-21/hosted-service.md).

**Project mode — deploying this repository's templates**: with `TEMPLAITOR_PROJECT=<folder>` (or `project:`)
the service serves **one** templaitor project — in the Docker image, `/app`: the templates of this repository —
as the application `project`: the send API (`/v1/send`, `/v1/render`, `/v1/versions`, `/v1/templates`) with
API keys from `TEMPLAITOR_API_KEYS` (comma separated, ≥ 24 characters), admins from `TEMPLAITOR_ADMINS` (they sign in to see the send
history, add email services or create more API keys; with `TEMPLAITOR_SMTP_APPS=true` the project sends with the
deployment's SMTP, `TEMPLAITOR_SMTP_*`, and needs no email service), sign-up by invitation, and a **read-only** editor: the templates change
in the repository and are deployed again. No other applications can be created. The image has no `.git`, so
the version history goes in as a snapshot (`templaitor versions export` → `.templaitor/versions.json`; CI
and `make docker` run it), and pinned versions keep working. `deploy/docker-compose.yml` and the Helm chart
(`project.enabled`, `project.apiKeys`, `project.admins`) use project mode by default; set
`TEMPLAITOR_PROJECT=` (empty) / `project.enabled=false` for the multi-application service.

```bash
docker run -p 3000:3000 -e TEMPLAITOR_SECRET=… -e TEMPLAITOR_PROJECT=/app \
  -e TEMPLAITOR_API_KEYS=$(openssl rand -hex 24) -e TEMPLAITOR_SMTP_HOST=smtp.example.com -e TEMPLAITOR_SMTP_APPS=true … ghcr.io/jgermade/templaitor
```

**Database**: SQLite (a file in the data volume) by default — one instance. **Postgres** for several
instances behind a load balancer: `TEMPLAITOR_DATABASE_URL=postgres://…` (or `database.url`), together with
`TEMPLAITOR_STORAGE=db` so the templates are not on one instance's disk. With Docker:

```bash
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.postgres.yml --env-file deploy/.env up -d --build
```

Migrations run on start (an advisory lock serializes them between instances), the send queue is claimed
with `FOR UPDATE SKIP LOCKED` (no message is sent twice), and with `db` storage every instance re-reads the
templates another instance changed and stores its own changes before answering. The service tests run
against Postgres too when `TEMPLAITOR_TEST_POSTGRES_URL` points to a server (CI does it).

## Architecture

```
bin/templaitor.js          CLI (compile · pdf · validate · engines · editor · new · versions · serve)
src/index.js               public API of the npm package: createEngine() (render, attachments, pdf, compile, versions)
src/shared/                code shared by Node and the browser
  mjml-tree.js             MJML parser/serializer that keeps $ commands and Jinja2
  components.js            component catalog (attributes, valid nesting)
  imports.js               $import calls with parameters
  semantics.js             paragraph / heading semantics
  django.js                Jinja2 → Django translation of the compiled output (output.syntax: django)
  attachments.js           attachments frontmatter (normalized list)
src/engine/                compilation engine (ported from doomus-rs)
  pipeline.js              frontmatter → $import/layout → $ commands → guard → MJML → HTML/TXT
  design.js                design-mode annotation (node ids, editable regions, chips)
  a11y.js                  accessibility checker (WCAG 2.1 AA)
  pdf.js                   PDF engines
  web-fonts.js             web-font style sheets downloaded and embedded (a11y-pdf, sandbox)
  validate.js              PDF validators: a11y-pdf.js (a11y-pdf) and verapdf.js (veraPDF)
  attachments.js           email attachments (local PDF templates per language, remote files)
  versions.js · history.js template versions (list, read, save, init) · git version store
  snapshot.js              versions exported from git for deployments without .git (read-only store)
  message.js               a template rendered for one recipient (send API and library)
  commands.js · guard.js · resolver.js · render.js · project.js
src/server/server.js       editor HTTP API + static files (local editor; reused per app by the service)
src/service/               hosted service (templaitor serve)
  app.js                   routes: auth, applications, app-scoped editor API, /v1 send API, editor SPA
  auth.js · mailer.js      email codes, passkeys (WebAuthn), sessions · service emails
  repo.js · db/            data access (portable SQL, async) · SQLite and Postgres adapters, migrations
  storage.js · workspaces.js   fs/db template storage · one project + editor handler per app
  mail-services.js         email services: the SMTP servers applications send with
  sender.js · netguard.js  send queue and SMTP delivery · SSRF-safe fetch for remote attachments
  versions.js              version store in the database (db storage)
editor/                    Svelte 5 + Vite SPA (→ dist/editor)
  src/stores/editor.svelte.js   state: the source texts are the single source of truth
  src/lib/bridge.js             iframe script (selection, inline editing, serialization)
templaitor.config.yml · templates/   this repository's templates (deployed and shipped in the package)
examples/demo/             demo project (starter of new applications)
```

## Automatic deploys

A release can end by deploying itself with [deploymatic](https://github.com/jgermade/deploymatic): the last job of
`release.yml` asks the server for the deploy with its GitHub OIDC token (`scripts/request-deploy.sh`, no secrets)
and waits for the result. It is off until the repository variable `DEPLOYMATIC_URL` exists. The image is signed,
and deploymatic checks the signature and deploys it by digest.

1. Install templaitor once with `setup.sh --method helm`: deploymatic changes only its image.
2. Let deploymatic change workloads in that namespace (values of its Helm chart):

   ```yaml
   rbac:
     namespaces:
       - name: templaitor
   ```

3. Declare the project in the configuration of deploymatic, or the same in its admin panel. `audience` is the
   public URL of deploymatic, exactly as in `DEPLOYMATIC_URL`:

   ```yaml
   projects:
     templaitor:
       artifact:
         image: ghcr.io/jgermade/templaitor
         version_pattern: '^\d+\.\d+\.\d+$'
         cosign:
           identity: https://github.com/jgermade/templaitor/.github/workflows/release.yml@refs/heads/main
           issuer: https://token.actions.githubusercontent.com
       environments:
         production:
           allow:
             - issuer: github
               audience: https://deploy.example.com
               claims:
                 sub: repo:jgermade/templaitor:environment:production
                 job_workflow_ref: jgermade/templaitor/.github/workflows/release.yml@refs/heads/main
           target:
             type: kubernetes
             namespace: templaitor
             workload: deployment/templaitor
             container: templaitor
   ```

4. In GitHub, set the variable (*Settings → Secrets and variables → Actions → Variables*):
   `DEPLOYMATIC_URL=https://deploy.example.com`.

With SQLite there is one replica, so each deploy has a short interruption. A version that does not start is reported
as failed but not rolled back: `kubectl rollout undo deployment/templaitor -n templaitor`. Changes of the Helm chart
itself still need `setup.sh update --method helm`.

Check the signature of an image by hand:

```bash
cosign verify ghcr.io/jgermade/templaitor:latest \
  --certificate-identity https://github.com/jgermade/templaitor/.github/workflows/release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Website, CI and releases

- **Landing page**: `site/` (static, accessible: axe-core reports no WCAG violations on desktop and
  mobile). `make site` builds it into `dist/site`; `make screenshots` regenerates `site/screenshots/`
  from the demo project.
- **API reference** (`/api/` of the site): `site/api/index.html` documents every HTTP endpoint — send API
  (`/v1`), editor API (`/api`, `/preview`, `/static`), sign-in (`/auth`), applications (`/apps`) and
  `/healthz`. A test fails when a route is added or removed without updating it.
- **Editor demo** (`/demo/` of the site): the real editor and engine running in the browser, without a
  server. `npm run build:demo` (`vite.demo.config.js`) bundles `editor/demo`: Node built-ins are replaced by
  shims (`editor/demo/shims`: an in-memory `fs` persisted to IndexedDB, `mjml-browser`, the browser build of
  nunjucks), `fetch('/api/…')` is answered by the same route table as the server (`createRoutes`), versions are
  kept in the browser, and `/static/` images become `data:` URLs. It starts from `examples/demo`; "Reset demo"
  restores it. PDFs and attached documents are rendered and validated in the browser with
  [a11y-pdf](https://github.com/jgermade/a11y-pdf) compiled to WebAssembly: the `child_process` shim runs the
  `a11y-pdf` command (`editor/demo/a11y-pdf`), so the engine uses it as it uses the native binary. It runs in a
  worker, and its modules and fonts load with the first PDF. They come from npm (`@a11y-pdf/render-wasm` and
  `@a11y-pdf/checker`, development dependencies). Sending email needs a server and
  answers `501`; remote attachments load only from hosts that allow it (CORS).
- **`build.yml`** (push to `main`, pull requests, manual, reusable): installs dependencies, installs
  WeasyPrint, veraPDF and a11y-pdf (the version the `Dockerfile` pins) so the tests render the demo PDF with
  every engine and validate it against PDF/UA-1, runs the tests, builds the
  editor, the site, the binary bundles (`scripts/build-binary.mjs`, smoke-tested: `version`, `compile`,
  `serve`) and the Helm chart (`helm lint` + render checks), and uploads two artifacts: `build` (npm package
  `.tgz`, editor `.zip`, `templaitor-<os>-<arch>.tar.gz` + `.sha256`, `templaitor-chart-<version>.tgz`) and
  `site`. A second job builds the Docker image and smoke-tests it (`/healthz`, a PDF with WeasyPrint, a
  PDF rendered and validated with a11y-pdf).
- **`release.yml`** (manual, input `version`: `patch` · `minor` · `major`): computes the next version,
  runs `build.yml` with it, commits the version bump, tags `vX.Y.Z`, creates the GitHub release with the
  build attached, publishes the npm package, pushes the Docker image to `ghcr.io/jgermade/templaitor` (`X.Y.Z`, `X.Y`, `latest`;
  amd64 + arm64), signed with cosign, and the chart to `oci://ghcr.io/jgermade/charts/templaitor`, and deploys the site
  (with `setup.sh`) to GitHub Pages.
  Requires `release.yml` as the trusted publisher of the package (npm: *Settings → Trusted publishing*, allowing
  `npm publish`; there is no npm token), *Settings → Pages → Source: GitHub Actions*, permission for the workflow to push the version
  commit and tag to the branch it runs on, and — after the first release — the `templaitor` and
  `charts/templaitor` packages set to **public** in GitHub (*Packages → Package settings*) so they can be
  pulled without logging in.
- **Local builds**: `make binary` (bundle for this machine, reusing the local Node), `make docker`,
  `make helm` (lint + package, needs `helm`).
- **`chart.yml`** (manual with a `version`, or called by `release.yml`): pushes the chart attached to that
  GitHub release to `oci://ghcr.io/jgermade/charts`. Helm is pinned to v3 (Helm 4's `helm push` fails
  against ghcr.io). Run it by hand to republish the chart of an existing release.
- **`pages.yml`** (manual, or called by `release.yml`): builds the site (landing page, API reference and
  demo) and deploys it to GitHub Pages, with upload and deployment in separate jobs. Run it on its own to
  redeploy the site.

Project plan: [`ROADMAP/`](ROADMAP/) · project memory: [`RECORD/`](RECORD/) · conventions: [`AGENTS.md`](AGENTS.md).

## License

[MIT](LICENSE).

# Todos

- [ ] doomus-rs integration: replace `emails/_engine` with `templaitor compile` and read `*.subject.txt` in the backend.
- [ ] Floating format toolbar (bold, italic, link) for inline editing.
- [ ] Variable validation: warn about `{{ var }}` without demo data.
- [ ] Render the preview with minijinja (Rust) so it matches the runtime exactly.
- [x] Email attachments: local PDF templates (per language) and remote files.
- [ ] Template compare mode: code diff (MJML/YAML/data) and visual diff (side by side / overlay).
