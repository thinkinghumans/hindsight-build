# Mail layer

Drafts, approves, sends and logs Hindsight email. Every step is an event in the brain.

- `src/policy.js`: which Group owns which email, the three no-click types, and the owner-only check for prices, dates and credit.
- `src/compose.js`: the message (From and Reply-To are the Group, case number in the subject, plain branded HTML).
- `src/index.js`: draft, approve, discard, send; Resend transport.

Not connected yet: Google Chat cards, Gmail drafts, Resend webhooks, Odoo. Tests: `npm test` from the repository root.
