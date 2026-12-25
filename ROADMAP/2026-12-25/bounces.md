# Bounces

## Goal

Know which emails did not arrive, and stop sending to addresses that do not exist: it is lost effort, and
providers lower the reputation of senders who insist. Until now a message was `sent` once the SMTP server accepted
it, and `ROADMAP/2026-11-21/hosted-service.md` left bounces out of scope.

## Scope

- Recipients refused while sending, the notifications (RFC 3464) that arrive at a mailbox (IMAP), and an endpoint
  for webhooks. All of them mark the message and, when the address does not work, block it.
- Console: settings of the mailbox, blocked addresses, bounces in the send history and the dashboard.

```mermaid
gantt
    title Bounces
    dateFormat YYYY-MM-DD
    section Service
    Notifications, mailbox and blocked addresses  :a1, 2026-12-25, 1d
    Console, API reference and README             :a2, 2026-12-25, 1d
    section Later, if needed
    Webhook formats of SES, Postmark and Mailgun  :b1, 2027-01-11, 3d
    Spam complaints (RFC 5965)                    :b2, after b1, 2d
```

## Risks

- Some providers replace the envelope sender: their bounces never reach the mailbox. They need the endpoint.
- Notifications that do not follow RFC 3464 are ignored.
