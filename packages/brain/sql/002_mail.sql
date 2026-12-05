-- Mail log: views over brain.events. Nothing here stores data of its own
-- except the case number counter.

create schema if not exists mail;

create sequence if not exists mail.case_number start 1001;

-- Every mail event, newest first, with its links.
create or replace view mail.log as
  select seq, id, recorded_at, occurred_at, kind, actor,
         refs->>'case'    as case_ref,
         refs->>'group'   as mail_group,
         refs->>'draft'   as draft_id,
         refs->>'customer' as customer_ref,
         refs->>'order'   as order_ref,
         refs->>'invoice' as invoice_ref,
         refs->>'machine' as machine_ref,
         body
  from brain.events
  where kind like 'mail.%'
  order by seq desc;

-- The latest state of each draft, rebuilt from its events.
create or replace view mail.drafts as
  select distinct on (refs->>'draft')
         refs->>'draft' as draft_id,
         refs->>'case'  as case_ref,
         refs->>'group' as mail_group,
         kind           as last_event,
         actor          as last_actor,
         recorded_at    as last_at
  from brain.events
  where kind like 'mail.%' and refs ? 'draft'
  order by refs->>'draft', seq desc;
