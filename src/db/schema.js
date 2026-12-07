/**
 * Praxon's PostgreSQL schema. It is idempotent: it can be run on every startup.
 *
 * audit_events is append-only: a trigger rejects UPDATE, TRUNCATE and DELETE. The only exception is the
 * praxon_prune_audit() function, which is the retention. Recommended: the application role has only
 * INSERT and SELECT on the table and EXECUTE on the function, and another role (the migrations one) is the owner.
 */
export const SCHEMA_SQL = `
create table if not exists audit_events (
  id        bigserial primary key,
  ts        timestamptz not null default now(),
  event     text not null,
  org       text,
  user_id   text,
  session_id text,
  tool      text,
  payload   jsonb not null default '{}'::jsonb
);
create index if not exists audit_events_ts_idx on audit_events (ts desc);
create index if not exists audit_events_event_idx on audit_events (event, ts desc);
create index if not exists audit_events_user_idx on audit_events (org, user_id, ts desc);

create or replace function praxon_audit_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' and current_setting('praxon.prune', true) = 'on' then
    return old;
  end if;
  raise exception 'audit_events es append-only (% no permitido)', tg_op;
end;
$$ language plpgsql;

drop trigger if exists audit_events_no_change on audit_events;
create trigger audit_events_no_change before update or delete on audit_events
  for each row execute function praxon_audit_guard();
drop trigger if exists audit_events_no_truncate on audit_events;
create trigger audit_events_no_truncate before truncate on audit_events
  for each statement execute function praxon_audit_guard();

create or replace function praxon_prune_audit(days integer) returns bigint security definer set search_path = public, pg_temp as $$
declare n bigint;
begin
  -- Floor: even a caller with EXECUTE cannot wipe the recent audit (retention below 30 days is refused, not applied).
  if days is null or days < 30 then return 0; end if;
  perform set_config('praxon.prune', 'on', true);
  delete from audit_events where ts < now() - make_interval(days => days);
  get diagnostics n = row_count;
  perform set_config('praxon.prune', 'off', true);
  return n;
end;
$$ language plpgsql;
revoke all on function praxon_prune_audit(integer) from public;
revoke update, delete, truncate on audit_events from public;

create table if not exists conversations (
  org        text not null,
  user_id    text not null,
  session_id text not null,
  history    jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (org, user_id, session_id)
);
create index if not exists conversations_updated_idx on conversations (updated_at);

create table if not exists admins (
  id             bigserial primary key,
  email          text not null unique,
  password_hash  text not null,
  totp_secret_enc text not null,
  last_totp_step bigint not null default 0,
  failed_count   integer not null default 0,
  locked_until   timestamptz,
  created_at     timestamptz not null default now()
);

create or replace function praxon_admins_limit() returns trigger as $$
begin
  perform pg_advisory_xact_lock(727002);
  if (select count(*) from admins) >= 10 then
    raise exception 'there can be at most 10 administrators';
  end if;
  return new;
end;
$$ language plpgsql;
drop trigger if exists admins_max_two on admins;
drop trigger if exists admins_limit on admins;
create trigger admins_limit before insert on admins for each row execute function praxon_admins_limit();

create table if not exists admin_sessions (
  token_hash text primary key,
  admin_id   bigint not null references admins(id) on delete cascade,
  csrf       text not null,
  created_at timestamptz not null default now(),
  last_seen  timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists admin_sessions_exp_idx on admin_sessions (expires_at);

-- Second factor by email: the secret of an authenticator app is optional.
alter table admins alter column totp_secret_enc drop not null;

create table if not exists admin_challenges (
  id         text primary key,
  admin_id   bigint not null references admins(id) on delete cascade,
  code_hash  text not null,
  attempts   integer not null default 0,
  created_at timestamptz not null,
  expires_at timestamptz not null
);
create unique index if not exists admin_challenges_admin_idx on admin_challenges (admin_id);

-- Salesforce OAuth per user: the refresh token is stored encrypted (AES-GCM bound to org:user); a state lives minutes and is single use.
create table if not exists sf_oauth_tokens (
  org          text not null,
  user_id      text not null,
  refresh_enc  text not null,
  instance_url text not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  primary key (org, user_id)
);
create table if not exists sf_oauth_states (
  state_hash   text primary key,
  org          text not null,
  user_id      text not null,
  verifier_enc text not null,
  expires_at   timestamptz not null
);

create table if not exists used_tickets (
  jti        text primary key,
  expires_at timestamptz not null
);
create index if not exists used_tickets_exp_idx on used_tickets (expires_at);
`;

/** Applies the schema. `db` is any object with query(text, params) (pg.Pool or PGlite). */
export async function migrate(db) {
  // A single text with several statements: pg accepts it without parameters; PGlite needs exec().
  if (typeof db.exec === 'function') await db.exec(SCHEMA_SQL);
  else await db.query(SCHEMA_SQL);
}
