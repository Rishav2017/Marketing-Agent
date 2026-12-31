-- X (Twitter) agent, on the same core as the LinkedIn and Facebook agents.

create table x_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  status text not null default 'queued' check (status in ('queued', 'drafting', 'completed', 'failed')),
  tone text not null,
  topic text,
  -- A post written for another network, to be reworded for X.
  adapt_from text,
  wanted integer not null check (wanted between 1 and 5),
  stopped_early text,
  error text,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index x_batches_org_idx on x_batches (org_id, created_at desc);

create table x_posts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  batch_id uuid not null references x_batches (id) on delete cascade,
  position integer not null,
  tone text not null,
  angle text not null,
  body text not null,
  original_body text not null,
  checks jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'approved', 'posting', 'unconfirmed', 'posted', 'dismissed')),
  rewrites integer not null default 0,
  edited boolean not null default false,
  post_url text,
  decided_by text,
  decided_at timestamptz,
  posted_via text check (posted_via in ('manual', 'api', 'practice')),
  remote_id text,
  posted_by_user uuid,
  publish_started_at timestamptz,
  publish_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (batch_id, position)
);
create index x_posts_org_idx on x_posts (org_id, status, created_at desc);
create index x_posts_publish_idx on x_posts (org_id, publish_started_at desc);

-- A person's own X account. X's access token lasts two hours and is renewed with the
-- refresh token; both are stored encrypted and never handed out.
create table x_connections (
  org_id uuid not null references orgs (id),
  user_id uuid not null,
  -- X's id and handle for the account, from its sign-in.
  x_user_id text not null,
  username text not null,
  name text not null,
  access_token_enc text not null,
  refresh_token_enc text,
  scopes text not null,
  -- When the access token stops working. Renewed from the refresh token when one was given.
  expires_at timestamptz not null,
  -- X stopped accepting the sign-in: the person has to connect again.
  invalid boolean not null default false,
  connected_at timestamptz not null default now(),
  primary key (org_id, user_id)
);

do $$
declare t text;
begin
  foreach t in array array['x_batches', 'x_posts', 'x_connections'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;

-- The cost ledger: a row may also belong to an X batch.
alter table node_runs add column x_batch_id uuid references x_batches (id) on delete cascade;
alter table node_runs drop constraint node_runs_one_subject;
alter table node_runs add constraint node_runs_one_subject check (num_nonnulls(run_id, scan_id, linkedin_batch_id, facebook_batch_id, ad_plan_id, x_batch_id) = 1);
create index node_runs_x_batch_idx on node_runs (x_batch_id);

-- An approved X post can be scheduled like the others.
alter table scheduled_posts drop constraint scheduled_posts_channel_check;
alter table scheduled_posts add constraint scheduled_posts_channel_check check (channel in ('linkedin', 'facebook', 'x'));
