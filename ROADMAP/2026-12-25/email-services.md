# Email services

## Goal

An application had one SMTP, and in project mode it sent with the system SMTP (the one of the sign-in codes) without
anybody deciding it. If the provider blocks that account because of what an application sends, nobody can sign in with
a code. Applications need a list of services to send with, and the system SMTP has to stay out of it unless the owner
allows it.

## Scope

- A list for each application and another one that the owner shares with all of them. The application selects one and a
  request can name another.
- The system SMTP: a permission of the owner (default: no), or of the configuration.
- The SMTP that an application had becomes its first service.

```mermaid
gantt
    title Email services
    dateFormat YYYY-MM-DD
    section Service
    Lists, selection and permission      :a1, 2026-12-25, 1d
    Console, API reference and README    :a2, 2026-12-25, 1d
    section Later, if needed
    Shared services for some applications only  :b1, 2027-01-18, 2d
    Another service when one fails              :b2, after b1, 3d
```

## Risks

- Project-mode deployments that sent with `TEMPLAITOR_SMTP_*` stop sending until they allow it
  (`TEMPLAITOR_SMTP_APPS=true`) or add a service. The server says so when it starts.
