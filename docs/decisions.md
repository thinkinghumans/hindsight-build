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

- **One brain for the group:** Hindsight, Thinking Humans and Lorin share one brain. Every event belongs to one company; people read by company and Group, the owner reads everything.
- **Odoo for everything** (customers, quotes, orders, stock, purchasing, invoicing, accounts), on the Custom plan for API access. Odoo does not email customers itself; the mail layer does.
- **Odoo set-up (5 Dec 2026):** Custom plan. A Machines list (serial, type, install year, owner) under Contacts, shown on each customer; group email picks owners from it, and a company's machines count for its people. Marketing consent is a field on each contact, on for everyone: the owner confirmed all customers have consented. Unsubscribes and Odoo's blacklist still always win. The mail layer reads Odoo over the JSON-2 API with its own key.
- **Google Workspace Business Plus**, for Vault retention.
- **Anyone in a Group may send ordinary replies.** Drafts waiting for the owner get a Chat reminder every 4 working hours.
- **Sender names per Group**, for example "Hindsight Solutions Orders".
- **Every chat** also includes Google Meet transcripts, and later phone calls and WhatsApp.
- **Build in public** posts go out from the Thinking Humans accounts; drafts are approved in a Chat space. A weekly build log goes on thinkinghumans.com.
