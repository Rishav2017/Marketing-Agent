-- Facebook agent, on the same core as the LinkedIn agent: both keep their posts in tables of the same shape.

-- The id a network gave a post is called the same thing for every network.
alter table linkedin_posts rename column linkedin_urn to remote_id;
-- A batch can be "write this existing post again for this network" instead of "write new posts".
alter table linkedin_batches add column adapt_from text;

create table facebook_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  status text not null default 'queued' check (status in ('queued', 'drafting', 'completed', 'failed')),
  tone text not null,
  topic text,
  -- A post written for another network, to be reworded for Facebook.
  adapt_from text,
  wanted integer not null check (wanted between 1 and 5),
  stopped_early text,
  error text,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index facebook_batches_org_idx on facebook_batches (org_id, created_at desc);

create table facebook_posts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  batch_id uuid not null references facebook_batches (id) on delete cascade,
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
create index facebook_posts_org_idx on facebook_posts (org_id, status, created_at desc);
create index facebook_posts_publish_idx on facebook_posts (org_id, publish_started_at desc);

-- One Facebook Page per organisation: a Page belongs to the business, not to one person.
-- While the person is still choosing among several Pages, page_id is null and their own
-- (encrypted) token is kept; once a Page is chosen only that Page's token remains.
create table facebook_connections (
  org_id uuid primary key references orgs (id),
  page_id text,
  page_name text,
  page_token_enc text,
  user_token_enc text,
  -- The Pages to choose from: [{ "id": "...", "name": "..." }]. Never a token.
  choices jsonb not null default '[]',
  -- Facebook stopped accepting the token: the Page has to be connected again.
  invalid boolean not null default false,
  connected_by uuid not null,
  connected_at timestamptz not null default now(),
  check ((page_id is null) = (page_token_enc is null))
);

do $$
declare t text;
begin
  foreach t in array array['facebook_batches', 'facebook_posts', 'facebook_connections'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;

-- The cost ledger: a row belongs to an article run, a Reddit scan, a LinkedIn batch or a Facebook batch.
alter table node_runs add column facebook_batch_id uuid references facebook_batches (id) on delete cascade;
alter table node_runs drop constraint node_runs_one_subject;
alter table node_runs add constraint node_runs_one_subject check (num_nonnulls(run_id, scan_id, linkedin_batch_id, facebook_batch_id) = 1);
create index node_runs_facebook_batch_idx on node_runs (facebook_batch_id);
