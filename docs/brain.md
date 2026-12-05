# The Hindsight brain

The brain is the company's memory. Every email in and out, every approval, order, invoice, call note and fact it learns is written once and kept. Nothing is edited or deleted.

## Rules

1. **One log.** Everything is an event in `brain.events`. Other tables are views or projections rebuilt from the log.
2. **Append-only.** The database refuses update, delete and truncate on the log and on facts. Tested.
3. **Hash chain.** Each event carries the hash of its content and of the event before it. `brain.verify_chain()` finds the first row that was changed. Tested, including someone who switches the rules off to edit history.
4. **Facts are replaced, not edited.** A newer fact names the one it replaces (`supersedes`). `brain.current_facts` shows what is true now; the full history stays.
5. **Every fact has a source.** A fact lists the events it was learned from, so any answer can be traced to the email, order or note behind it.
6. **Personal data can be forgotten without breaking memory.** Personal fields are encrypted with one key per person. Forgetting a person destroys their key: the text can never be read again, the chain still checks out, and the log records that it happened. This is how "immutable" and the right to erasure live together.
7. **Kept in more than one place.** The database keeps point-in-time history. Each day the new events and the latest chain hash are copied to a storage bucket with a locked retention policy, so even the database owner cannot remove them. (Planned; not built yet.)

What the rules do not do: someone with full control of the database can switch the rules off. They cannot do it unseen, because the chain breaks and the locked daily copies disagree.

## Shape

```
Gmail / Groups ─┐
Google Chat ────┤                ┌─ facts (current_facts)
Resend events ──┼─► brain.events ┼─ mail.log, mail.drafts
Odoo ───────────┤   (append-only,├─ search index (planned)
Website forms ──┤    hash-chained)└─ daily locked copy (planned)
People's notes ─┘
```

- **Event:** `source` (gmail, chat, resend, odoo, site, person, brain), `kind` (for example `mail.received`, `mail.sent`, `order.confirmed`, `fact.asserted`), `actor`, `refs` (links: case, customer, contact, machine, order, invoice, group), `body` (non-personal content), `sealed` (encrypted personal content).
- **Links** are how everything connects: one query on `refs` returns every email, order and note for a case, customer, machine or invoice.
- **Case numbers** look like `HS-1001` and travel in the email subject, so replies find their case even when mail headers are lost.

## How mail uses it

Every step of an email is an event: drafted, approved, approval refused, discarded, sent, send failed (later: delivered, bounced, replied). The mail log is a view of those events. See `services/mail`.

## Built so far (5 Dec 2026)

- `packages/brain/sql/001_brain.sql`: the log, chain, refusal rules, facts, forgetting.
- `packages/brain/sql/002_mail.sql`: mail log views and case numbers.
- `packages/brain/src/index.js`: append, verify, facts, encrypt, forget.
- Tests run on an in-memory Postgres (PGlite). No live database yet.

## Chats

Every chat becomes events of kind `chat.message`, linked to its space, case and customer where known:

- **Google Chat spaces:** the Hindsight Chat app is a member of every space and receives each message as it is posted.
- **Direct and group messages between people:** an app cannot see these by default. They come in through admin-approved read access to Chat, or from Vault exports. The exact route is to be confirmed on our Workspace edition.
- **Website chat and AI assistant chats:** each turn is sent to the brain as it happens.

## Imports

Earlier records are imported as events with their original dates and a `source_key` (the item's id in its source), so running an import twice never stores anything twice. Tested.

## Live database (5 Dec 2026)

- Neon project `group-brain`, Frankfurt (aws-eu-central-1), Postgres 18, database `brain`.
- Three logins: owner (schema changes only), `brain_writer` (add events and read; cannot update, delete or switch off the guards), `brain_reader` (read only; cannot see encryption keys). Checked on a throwaway copy of the database: all 12 checks passed.
- Keys live in Doppler (`hindsight-build`), never in this repository. `scripts/db.mjs` sets up logins, applies the schema and checks the chain.

## Next

2. Daily locked copy to a Google Cloud Storage bucket with a retention lock.
3. Sources: Gmail and Groups, Google Chat, Resend webhooks, Odoo.
4. Search over events and facts.
