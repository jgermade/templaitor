# a11y-pdf as a PDF/UA-1 validator

Request: integrate the checker of [a11y-pdf](https://github.com/jgermade/a11y-pdf) (Rust, PDF/UA-1, parity
with PAC) as a validator of templaitor's PDFs, next to veraPDF.

## Why

- Validating today needs veraPDF: Java, or Docker with the `verapdf/cli` image (hundreds of MB). a11y-pdf is
  a single native binary (`a11y-pdf check --format json`).
- Its checker (v0.1.0) covers the 106 rules of the veraPDF PDF/UA-1 profile plus 2 that PAC checks, and agrees
  with PAC on four corpora: the same standard, a second opinion with the reference checker's judgment.
- It is the first step towards using a11y-pdf as a PDF engine too, once its renderer paginates (later plan).

## Scope

- `src/engine/verapdf.js` → validators: **a11y-pdf** (`TEMPLAITOR_A11Y_PDF` or `a11y-pdf` in the PATH) and
  **veraPDF** (as today). The same result shape (`validator`, `profile`, `compliant`, `rules`…), so the CLI,
  the editor (PDF view, accessibility report) and `compile --validate` need no other change.
- Choice: `pdf.validator: auto | a11y-pdf | verapdf` in the config, `--validator` in the CLI, `validator` in the
  API. `auto` prefers a11y-pdf for PDF/UA-1; other profiles (PDF/A: `--flavour 2b`) stay with veraPDF.
- a11y-pdf rule ids (`ua1-7.1-3`) map to veraPDF's (`7.1-3`), so the plain-language hints are shared.
  `needs-review` results (human judgment) are reported apart and do not fail the validation.
- `templaitor engines` and the editor list every available validator.
- Tests: result mapping with a fixture report (always), and the demo invoice validated by both when they are
  installed (both must agree that it is PDF/UA-1).

Out of scope (later): shipping the binary (a11y-pdf has no release binaries yet: a release workflow there,
then the Dockerfile and `scripts/setup` can download it); a11y-pdf as a PDF engine (`pdf.engine: a11y-pdf`).

## Risks

- Disagreement between validators on a template's PDF: report it (it is a finding for a11y-pdf), keep the
  failure. The test pins the demo invoice as compliant for both.
- a11y-pdf report format changes (pre-1.0): the mapping reads few fields (`rule`, `clause`, `summary`,
  `outcome`, `findings`) and the test uses a stored report.

## Schedule

```mermaid
gantt
    title a11y-pdf as validator
    dateFormat YYYY-MM-DD
    section templaitor
    Plan                                   :done, p1, 2026-12-05, 1d
    Validator abstraction and a11y-pdf      :done, v1, 2026-12-05, 1d
    Config, CLI, API and editor             :done, v2, after v1, 1d
    Tests and docs                          :done, v3, after v1, 1d
    section Later
    a11y-pdf release workflow (a11y-pdf)    :done, l1, 2026-12-05, 1d
    a11y-pdf as a PDF engine                :done, l3, 2026-12-05, 1d
    Release v0.1.0 (owner runs it)          :done, l4, after l3, 1d
    Binary in Dockerfile and CI             :done, l2, after l4, 1d
```

## Status (2026-12-05, later)

The PDF engine came before the Docker download: a11y-pdf's renderer paginates (margin boxes, named pages,
running elements), so `pdf.engine: a11y-pdf` works with a locally built or installed binary. The Dockerfile
and setup script download the release binary once the owner publishes v0.1.0 (Actions → Release on a11y-pdf's
`main`).

## Status (2026-12-05, release)

a11y-pdf v0.1.0 is published (after two workflow fixes there: the retired `macos-13` runner, and the staging
directory uploaded with the archives). The Docker image installs its static musl binary (amd64 and arm64,
pinned by version and SHA-256 in the `Dockerfile`), and CI installs the same binary for `npm test`, so the
a11y-pdf engine and validator tests run with the real binary, and the Docker smoke test renders and validates
the invoice with it. `site/setup.sh` is unchanged: it installs templaitor's own bundle, not the PDF tools.
