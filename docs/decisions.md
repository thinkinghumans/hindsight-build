# Decisions

## 5 Dec 2026

- **Mail runs from Google Workspace.** People work in Gmail, Google Groups and Google Chat spaces. Drafts and approvals happen there. No separate staff app.
- **Groups:**
  - orders@: orders, quotes, stock, delivery and shipping
  - support@: machines, faults, service visits, spare parts help, service reports
  - accounts@: invoices, payments, statements, credit and refunds
  - hello@: general questions, the website form, anything not yet sorted
  Every email goes out from its Group with Reply-To set to the same Group, so replies land there.
- **No-click emails:** only the acknowledgement, the order confirmation and the shipped notice. Everything else waits for a person to click Send.
- **Prices, dates and credit:** only the owner may approve, for now. This applies even to the three automatic emails if their written text mentions any of these.
- **English only.**
- **The brain** keeps every email and event in one append-only, hash-chained log. See brain.md.
- **We build in public.** Customer data, contracts, prices and legal matters stay out of this repository.

- **Starting memory:** the brain is loaded with the business's earlier records (customers, machines, orders, past cases and email), with personal details encrypted like everything else.
- **Every chat is recorded:** Google Chat spaces and direct messages, the website chat, and AI assistant chats. Staff are told in writing before capture starts.

## Open

- Odoo as the one system for customers, orders, stock and invoices (recommended; plan choice pending).
- Google Workspace edition.
