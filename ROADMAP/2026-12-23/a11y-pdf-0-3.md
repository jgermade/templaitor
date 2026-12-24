# a11y-pdf 0.3.0: PDF/A, fillable forms and attached files

## Goal

Use what a11y-pdf 0.3.0 adds: PDF/A together with PDF/UA-1, fillable forms, files embedded in the PDF and the
PDF/UA-2 rules of its checker. The Docker image and CI ship that version (they had 0.1.2).

## Scope

- Frontmatter: `pdf.pdfa`, `pdf.fillable` and `pdf.attachments`, with the first two in the editor's settings.
- The engine choice takes them into account: `auto` picks an engine that writes all of them, and an engine chosen
  by name that cannot is an error.
- WeasyPrint stays the default and the recommended engine for the other documents.
- PDF/UA-2 validation with a11y-pdf (`--flavour ua2`).

```mermaid
gantt
    title a11y-pdf 0.3.0 in templaitor
    dateFormat YYYY-MM-DD
    section a11y-pdf
    Release 0.3.0                      :a1, 2026-12-23, 1d
    section templaitor
    Options, engine choice and editor  :b1, 2026-12-23, 1d
    Docker image and CI                :b2, 2026-12-23, 1d
    section Later
    PDFs in the browser demo (WebAssembly) :c1, 2026-12-28, 3d
```

## Risks

- Between 0.1.2 and 0.3.0 the renderer changed a lot (page breaks, tables, flex): documents rendered with
  a11y-pdf can paginate in another way.
