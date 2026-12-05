# Hindsight build

Internal tools for Hindsight Solutions (a trading name of Additive Manufacturing Technologies Hungary Kft.), and the shared company brain for the Thinking Humans group.

The website is not here. It lives in thinkinghumans/hindsightsolutions-com.

## Rules

- People work in Google Workspace: Gmail, Google Groups, and Google Chat spaces. There is no separate staff app.
- Nothing goes to a customer without a person's click, except emails the owner has approved by name.
- Every email, in or out, is logged and linked to the customer, machine, order and invoice, so the company brain can read it.
- Customers, orders and invoices come from Odoo.
- We build in public. Code and plans here are public; customer data, contracts, prices and legal matters are not.
- Secrets live in the host's settings, never in this repository. Customer data never goes in this repository.

## Layout

- `docs/`: plans and decisions (start with decisions.md and brain.md)
- `packages/brain/`: the brain: append-only, hash-chained memory
- `services/mail/`: the mail layer (Resend, Group addresses, case numbers, mail log)
- `apps/chat/`: the Google Chat app (draft approval cards and alerts)

## Status

5 Dec 2026: brain log and mail flow built and tested locally (`npm test`). Not deployed.
