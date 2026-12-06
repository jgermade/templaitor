# PDF web fonts (2026-12-05)

Follows [a11y-pdf-validator.md](a11y-pdf-validator.md): with a11y-pdf as a PDF engine and in the Docker image,
the remaining visible gap in real documents was the web font. The layouts link Inter from Google Fonts
(`<mj-font>`), and a11y-pdf never fetches network URLs, so it fell back to Noto and warned "style sheet not
loaded". The hosted service's sandbox has the same effect on every engine: only `data:` URLs and the static
directory load, so Inter appears only where it is installed as a system font.

## Goal

The web fonts a document links reach the PDF with a11y-pdf, and with every engine in the sandbox, without
letting the PDF engines (or a template) reach the network.

## Approach

- `src/engine/web-fonts.js`: before rendering, templaitor downloads the style sheets linked by
  `<link rel="stylesheet">` or `@import` from the hosts of `pdf.fontHosts` (default `fonts.googleapis.com`,
  `fonts.gstatic.com`), embeds their fonts as `data:` URLs and puts the result in a `<style>` element.
- Limits: https only, exact host names, no port or credentials, no redirects, 512 KB per style sheet, 8 MB per
  font, 10 s per request; downloads cached in memory, failures retried after a minute. What fails stays as it
  was and is reported as a render warning.
- Google Fonts serves TrueType to a non-browser user agent: a11y-pdf reads TrueType/OpenType, not WOFF/WOFF2.
- Where: a11y-pdf always; every engine in the sandbox. Outside the sandbox WeasyPrint, Prince and Chromium
  fetch fonts themselves, as before.
- Hosts: the project's `pdf.fontHosts`; in the sandbox the service's (`pdf.fontHosts` in
  `templaitor.server.yml` or `TEMPLAITOR_PDF_FONT_HOSTS`), never a project's, so a project cannot widen what
  the server fetches. `none` turns it off.

## Later

- WOFF/WOFF2 in a11y-pdf (`@font-face` sources from other providers that serve only WOFF2).
- ~~Margin boxes (header/footer) use `Helvetica, Arial`, which a11y-pdf does not have (Noto)~~: done, they take
  the font family most used in the document's body.

## Schedule

```mermaid
gantt
    title PDF web fonts
    dateFormat YYYY-MM-DD
    section templaitor
    Download and embed web-font style sheets   :done, w1, 2026-12-05, 1d
    Sandbox hosts from the service config      :done, w2, 2026-12-05, 1d
    Tests and docs                             :done, w3, 2026-12-05, 1d
    Header and footer in the document font     :done, w5, 2026-12-05, 1d
    section a11y-pdf (later)
    WOFF and WOFF2 fonts                       :w4, after w3, 2d
```
