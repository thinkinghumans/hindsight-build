-- Hindsight brain: one append-only, hash-chained event log.
-- Everything the company learns (email in and out, approvals, orders, notes, facts)
-- is written here once and never changed. Other tables are views or projections
-- rebuilt from this log.

create schema if not exists brain;

-- Row numbers come from this sequence, taken by the trigger inside the writer lock.
create sequence if not exists brain.event_seq;

create table if not exists brain.events (
  seq          bigint primary key,             -- set by the trigger, after the lock
  id           uuid        not null unique default gen_random_uuid(),
  recorded_at  timestamptz not null default now(),
  occurred_at  timestamptz not null default now(),
  company      text        not null default 'hindsight', -- one brain for the group: hindsight, thinkinghumans, lorin, ...
  source       text        not null,             -- gmail, chat, resend, odoo, site, person, brain
  kind         text        not null,             -- for example mail.received, mail.sent, fact.asserted
  actor        text,                             -- who or what caused it (role or system, not a secret)
  refs         jsonb       not null default '{}', -- links: case, customer, contact, machine, order, invoice, group
  body         jsonb       not null default '{}', -- non-personal content
  sealed       jsonb,                            -- personal content, encrypted per subject (see subject_keys)
  source_key   text unique,                      -- the item's id in its source (for example gmail:<message id>), so an import never doubles
  content_hash text        not null default '',
  prev_hash    text        not null default '',
  chain_hash   text        not null default '',
  constraint company_format check (company ~ '^[a-z][a-z0-9_]*$'),
  constraint kind_format check (kind ~ '^[a-z][a-z_]*(\.[a-z_]+)+$'),
  constraint refs_object check (jsonb_typeof(refs) = 'object'),
  constraint body_object check (jsonb_typeof(body) = 'object')
);

-- No two entries may follow the same entry: the chain can never fork.
create unique index if not exists events_prev_hash_unique on brain.events (prev_hash);

create index if not exists events_kind_idx on brain.events (kind, seq);
create index if not exists events_company_idx on brain.events (company, seq);
create index if not exists events_refs_idx on brain.events using gin (refs);

-- The exact text that is hashed for one event. Postgres prints jsonb in one
-- normal form, so the same event always gives the same text.
create or replace function brain.content_text(e brain.events) returns text
language sql immutable as $$
  select concat_ws('|',
    e.id::text,
    to_char(e.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    e.company, e.source, e.kind, coalesce(e.actor, ''),
    e.refs::text, e.body::text, coalesce(e.sealed::text, ''), coalesce(e.source_key, ''))
$$;

create or replace function brain.seal_event() returns trigger
language plpgsql as $$
declare
  last_hash text;
begin
  -- One writer at a time, so the chain has no forks.
  perform pg_advisory_xact_lock(7340001);
  -- The row number is taken only now, inside the lock, so seq order is chain order.
  -- (A default taken before the lock let two writers swap places: fixed 5 Dec 2026.)
  new.seq := nextval('brain.event_seq');
  new.recorded_at := now();
  select chain_hash into last_hash from brain.events order by seq desc limit 1;
  new.prev_hash    := coalesce(last_hash, repeat('0', 64));
  new.content_hash := encode(sha256(convert_to(brain.content_text(new), 'UTF8')), 'hex');
  new.chain_hash   := encode(sha256(convert_to(new.prev_hash || new.content_hash, 'UTF8')), 'hex');
  return new;
end $$;

create or replace function brain.refuse_change() returns trigger
language plpgsql as $$
begin
  raise exception 'brain.% is append-only: % refused', tg_table_name, tg_op
    using errcode = 'insufficient_privilege';
end $$;

drop trigger if exists events_seal on brain.events;
create trigger events_seal before insert on brain.events
  for each row execute function brain.seal_event();

drop trigger if exists events_no_update on brain.events;
create trigger events_no_update before update or delete on brain.events
  for each row execute function brain.refuse_change();

drop trigger if exists events_no_truncate on brain.events;
create trigger events_no_truncate before truncate on brain.events
  for each statement execute function brain.refuse_change();

-- Check the whole chain. Returns the first broken row, or nothing if all is well.
create or replace function brain.verify_chain()
returns table (seq bigint, problem text)
language plpgsql stable as $$
declare
  e brain.events;
  expected_prev text := repeat('0', 64);
begin
  for e in select * from brain.events order by events.seq loop
    if e.prev_hash <> expected_prev then
      seq := e.seq; problem := 'prev_hash does not match the row before'; return next; return;
    end if;
    if e.content_hash <> encode(sha256(convert_to(brain.content_text(e), 'UTF8')), 'hex') then
      seq := e.seq; problem := 'content changed after it was written'; return next; return;
    end if;
    if e.chain_hash <> encode(sha256(convert_to(e.prev_hash || e.content_hash, 'UTF8')), 'hex') then
      seq := e.seq; problem := 'chain_hash wrong'; return next; return;
    end if;
    expected_prev := e.chain_hash;
  end loop;
end $$;

-- Facts the brain holds. Written only by a fact.asserted event, never edited.
-- A newer fact replaces an older one by naming it in "supersedes".
create table if not exists brain.facts (
  event_id    uuid primary key references brain.events (id),
  recorded_at timestamptz not null,
  subject     text  not null,   -- for example customer:odoo:42, machine:SN-0001
  predicate   text  not null,   -- for example payment_terms, preferred_group
  value       jsonb not null,
  supersedes  uuid references brain.facts (event_id),
  stated_by   text  not null,
  source_ids  uuid[] not null default '{}'  -- the events this fact was learned from
);

-- Runs as the owner, so writers can add facts only through a fact.asserted event.
create or replace function brain.project_fact() returns trigger
language plpgsql security definer set search_path = brain, pg_temp as $$
begin
  if new.kind = 'fact.asserted' then
    insert into brain.facts (event_id, recorded_at, subject, predicate, value, supersedes, stated_by, source_ids)
    values (
      new.id, new.recorded_at,
      new.body->>'subject', new.body->>'predicate', new.body->'value',
      nullif(new.body->>'supersedes', '')::uuid,
      coalesce(new.actor, 'unknown'),
      coalesce(array(select jsonb_array_elements_text(new.body->'source_ids'))::uuid[], '{}'));
  end if;
  return null;
end $$;

drop trigger if exists events_project_fact on brain.events;
create trigger events_project_fact after insert on brain.events
  for each row execute function brain.project_fact();

drop trigger if exists facts_no_update on brain.facts;
create trigger facts_no_update before update or delete on brain.facts
  for each row execute function brain.refuse_change();

drop trigger if exists facts_no_truncate on brain.facts;
create trigger facts_no_truncate before truncate on brain.facts
  for each statement execute function brain.refuse_change();

create or replace view brain.current_facts as
  select f.* from brain.facts f
  where not exists (select 1 from brain.facts n where n.supersedes = f.event_id);

-- Personal data and the right to be forgotten.
-- Personal fields are encrypted with one key per person (subject). The log keeps
-- the ciphertext forever; forgetting a person destroys their key, so the text can
-- never be read again, while the chain still checks out.
create table if not exists brain.subject_keys (
  subject      text primary key,
  wrapped_key  text,             -- data key, encrypted with the master key; null once shredded
  created_at   timestamptz not null default now(),
  shredded_at  timestamptz
);

create or replace function brain.keys_one_way() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'subject keys are shredded, not deleted' using errcode = 'insufficient_privilege';
  end if;
  if old.shredded_at is not null then
    raise exception 'subject % is already forgotten', old.subject using errcode = 'insufficient_privilege';
  end if;
  if new.wrapped_key is not null or new.shredded_at is null or new.subject <> old.subject then
    raise exception 'a subject key can only be shredded' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

drop trigger if exists subject_keys_one_way on brain.subject_keys;
create trigger subject_keys_one_way before update or delete on brain.subject_keys
  for each row execute function brain.keys_one_way();
