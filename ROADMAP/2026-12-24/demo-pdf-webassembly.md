# PDFs in the browser demo (WebAssembly)

## Goal

The demo (`/demo/` of the site) renders the PDF of what is being edited and validates it, in the browser, with
a11y-pdf compiled to WebAssembly. Until now it served PDFs made when the site was built, without the edits.

## Scope

- PDF view, PDF/UA-1 validation, download and attached documents, for any draft.
- a11y-pdf is the only engine of the demo. The PDFs made with WeasyPrint at build time go away, and so does the
  tooling they needed in `pages.yml`.
- The packages are built from a commit of a11y-pdf until they are on npm.

```mermaid
gantt
    title PDFs in the browser demo
    dateFormat YYYY-MM-DD
    section Demo
    a11y-pdf command over WebAssembly        :a1, 2026-12-24, 1d
    Build in CI and Pages                    :a2, 2026-12-24, 1d
    section Later
    Publish the a11y-pdf packages on npm     :b1, 2026-12-28, 2d
    Take them from npm, without Rust in CI   :b2, after b1, 1d
```

## Risks

- The first PDF downloads the renderer and its fonts (about 5.6 MB compressed), and the first validation the
  checker (1.8 MB).
- Building the packages takes some minutes in CI when the commit changes (then they are cached).
