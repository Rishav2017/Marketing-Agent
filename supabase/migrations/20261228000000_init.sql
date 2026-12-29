-- SEO article pipeline schema.
-- Every table carries org_id and has RLS enabled AND forced, so even the table
-- owner is filtered. The app runs each transaction as `markie_app` with
-- `app.org_id` set (see src/db/client.ts); no org set means no rows.

do $$
begin
  if not exists (select from pg_roles where rolname = 'markie_app') then
    create role markie_app nologin;
  end if;
  execute format('grant markie_app to %I', current_user);
end $$;

create or replace function app_org_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;

create table orgs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid generated always as (id) stored,
  name text not null,
  created_at timestamptz not null default now()
);

create table memberships (
  org_id uuid not null references orgs (id),
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

create table runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  topic text not null,
  keyword text not null,
  competitors jsonb not null default '[]',
  status text not null default 'queued' check (status in (
    'queued', 'researching', 'briefing', 'drafting', 'checking',
    'awaiting_approval', 'publishing', 'published', 'rejected', 'halted', 'failed'
  )),
  halt_reason text,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One row per node output: research | brief | draft | checks | report.
create table run_artifacts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  run_id uuid not null references runs (id) on delete cascade,
  kind text not null check (kind in ('research', 'brief', 'draft', 'checks', 'report')),
  content jsonb not null,
  created_at timestamptz not null default now(),
  unique (run_id, kind)
);

-- One row per node execution: the per-node trace shown in the UI and the
-- ledger the run budget is computed from.
create table node_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  run_id uuid not null references runs (id) on delete cascade,
  node text not null,
  status text not null check (status in ('ok', 'error', 'halted')),
  model_steps integer not null default 0,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd numeric(12, 6) not null default 0,
  duration_ms integer not null default 0,
  error text,
  created_at timestamptz not null default now()
);
create index node_runs_run_idx on node_runs (run_id);

create table approvals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  run_id uuid not null unique references runs (id) on delete cascade,
  hook_token text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by text,
  comment text,
  requested_at timestamptz not null default now(),
  decided_at timestamptz
);

-- External side effects go through here. The unique key is what makes a
-- retried publish a no-op.
create table outbox (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  run_id uuid not null references runs (id) on delete cascade,
  kind text not null check (kind in ('cms.publish')),
  idempotency_key text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'sent')),
  attempts integer not null default 0,
  result jsonb,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (org_id, idempotency_key)
);

create table publications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  run_id uuid not null references runs (id) on delete cascade,
  outbox_id uuid not null unique references outbox (id),
  external_id text not null,
  url text not null,
  published_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array[
    'orgs', 'memberships', 'runs', 'run_artifacts', 'node_runs',
    'approvals', 'outbox', 'publications'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;

-- The one lookup that has to happen before an org is known: which org does a
-- signed-in user belong to. Security definer, returns only the org id.
create or replace function org_for_user(p_user_id uuid) returns uuid
  language sql stable security definer set search_path = public
  as $$ select org_id from memberships where user_id = p_user_id limit 1 $$;
revoke all on function org_for_user(uuid) from public;
grant execute on function org_for_user(uuid) to markie_app;

-- Single seeded org for now.
insert into orgs (id, name) values ('00000000-0000-0000-0000-000000000001', 'Default org');
