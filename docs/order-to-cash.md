# Order to cash

Odoo holds orders, stock, deliveries and invoices. The mail layer watches Odoo every
15 minutes (`api/orders-sync.js`, a private Vercel schedule) and does three things:

| When, in Odoo | What happens | Needs a click? |
|---|---|---|
| A sales order is confirmed | Order confirmation email from orders@, items and quantities, no prices | No |
| Its delivery is marked done | Shipped notice from orders@, items shipped and tracking if Odoo has it | No |
| Shipped goods are not yet invoiced | A draft invoice in Odoo, and a note in the Accounts space | Yes: a person checks VAT, posts it and sends it |

Rules:

- Nothing runs until `ORDER_FLOW_FROM` (an ISO time) is set. Only orders confirmed after it count.
- Orders imported from the old system (origin `Monday SO ...`) never get emails.
- Goods invoice on delivery. Customers pay on shipment (Immediate Payment).
- Odoo never emails customers itself: its payment reminders only create a to-do for a person.
- Every step is a brain event, so a repeated run does nothing twice.
- Order emails are checked on their fixed wording; product names and references are data.

Dry run against live Odoo (changes nothing):

    doppler run -p hindsight-build -c prd -- node scripts/orders-sync.mjs [since ISO]

Still to do before the first real order: company VAT number and address, NAV connection,
bank account, card payments, the Resend send key, and stock counts so deliveries can be done.
