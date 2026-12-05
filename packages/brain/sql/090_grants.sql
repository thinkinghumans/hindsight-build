-- Who may do what. Runs after the schema. Skipped where the roles do not exist (tests).
--   brain_writer: add events and read; shred a person's key. Never update or delete history.
--   brain_reader: read events, facts and the mail log. Never sees encryption keys.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'brain_writer') and exists (select 1 from pg_roles where rolname = 'brain_reader') then
    revoke all on schema brain, mail from public;
    revoke all on all tables in schema brain, mail from public;
    grant usage on schema brain, mail to brain_writer, brain_reader;
    grant select on all tables in schema brain, mail to brain_writer, brain_reader;
    revoke select on brain.subject_keys from brain_reader;
    grant insert on brain.events to brain_writer;
    grant insert, update (wrapped_key, shredded_at) on brain.subject_keys to brain_writer;
    grant usage on all sequences in schema brain, mail to brain_writer;
  end if;
end $$;
