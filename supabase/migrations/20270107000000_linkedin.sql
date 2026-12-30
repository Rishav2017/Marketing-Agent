-- LinkedIn agent, stage 1: drafts a person reviews, edits, approves and posts by hand.

-- One request for drafts.
create table linkedin_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  status text not null default 'queued' check (status in ('queued', 'drafting', 'completed', 'failed')),
  tone text not null,
  -- Optional: what the posts should be about. Typed or confirmed by a person.
  topic text,
  wanted integer not null check (wanted between 1 and 5),
  -- Set when drafting stopped before every post was written (budget).
  stopped_early text,
  error text,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index linkedin_batches_org_idx on linkedin_batches (org_id, created_at desc);

-- One draft. Nothing here is posted by Markie: "posted" means a person posted it on LinkedIn.
create table linkedin_posts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  batch_id uuid not null references linkedin_batches (id) on delete cascade,
  position integer not null,
  tone text not null,
  -- One line saying what the post is about, so drafts in a batch differ.
  angle text not null,
  body text not null,
  -- What the agent last wrote (the draft, or its latest rewrite), kept to compare with the person's edits.
  original_body text not null,
  -- Things for the person to check before posting, found by rules in code.
  checks jsonb not null default '[]',
  status text not null default 'draft' check (status in ('draft', 'approved', 'posted', 'dismissed')),
  rewrites integer not null default 0,
  edited boolean not null default false,
  post_url text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (batch_id, position)
);
create index linkedin_posts_org_idx on linkedin_posts (org_id, status, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['linkedin_batches', 'linkedin_posts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;

-- The cost ledger: a row now belongs to an article run, a Reddit scan or a LinkedIn batch.
alter table node_runs add column linkedin_batch_id uuid references linkedin_batches (id) on delete cascade;
alter table node_runs drop constraint node_runs_one_subject;
alter table node_runs add constraint node_runs_one_subject check (num_nonnulls(run_id, scan_id, linkedin_batch_id) = 1);
create index node_runs_linkedin_batch_idx on node_runs (linkedin_batch_id);
