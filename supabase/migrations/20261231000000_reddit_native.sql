-- Reddit agent, stage 1: find threads on Google and score them as opportunities.
-- Nothing here contacts Reddit, and nothing is posted.

-- What the organisation sells and what to search for. One row per org.
create table reddit_profiles (
  org_id uuid primary key references orgs (id),
  product_name text not null,
  description text not null,
  audience text not null default '',
  keywords jsonb not null default '[]',
  competitors jsonb not null default '[]',
  subreddits jsonb not null default '[]',
  updated_at timestamptz not null default now()
);

create table reddit_scans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  status text not null default 'queued' check (status in ('queued', 'searching', 'scoring', 'completed', 'failed')),
  -- The searches this scan runs, fixed when it starts.
  searches jsonb not null default '[]',
  searches_failed integer not null default 0,
  threads_found integer not null default 0,
  threads_scored integer not null default 0,
  threads_not_rated integer not null default 0,
  -- Set when scoring stopped before every thread was rated (budget).
  stopped_early text,
  error text,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index reddit_scans_org_idx on reddit_scans (org_id, created_at desc);

-- One row per Reddit thread per org, however many searches or scans find it.
-- Titles and snippets are text from Reddit with usernames removed. No author is stored.
create table reddit_threads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  external_id text not null,
  url text not null,
  subreddit text,
  title text not null,
  snippet text not null default '',
  posted_at timestamptz,
  -- Best place in an ordinary Google search, from the latest scan that found it.
  google_position integer,
  -- The model's answer, kept so the score can be recomputed without asking again.
  assessment jsonb,
  prompt_version integer,
  -- The scan in which rating this thread last failed, so that scan does not retry it.
  failed_scan_id uuid,
  score integer,
  is_opportunity boolean,
  intent_type text,
  intent_level text,
  reason text,
  breakdown jsonb,
  rules_version integer,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (org_id, external_id)
);

-- Which search found which thread in which scan, and where.
create table reddit_findings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  scan_id uuid not null references reddit_scans (id) on delete cascade,
  thread_id uuid not null references reddit_threads (id) on delete cascade,
  query text not null,
  -- Null when the search was inside one subreddit: that place is no Google ranking.
  position integer,
  unique (scan_id, thread_id, query)
);
create index reddit_findings_scan_idx on reddit_findings (scan_id);

do $$
declare t text;
begin
  foreach t in array array['reddit_profiles', 'reddit_scans', 'reddit_threads', 'reddit_findings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;

-- The cost ledger now serves any agent: a row belongs to an article run or to a Reddit scan.
alter table node_runs alter column run_id drop not null;
alter table node_runs add column scan_id uuid references reddit_scans (id) on delete cascade;
alter table node_runs add constraint node_runs_one_subject check (num_nonnulls(run_id, scan_id) = 1);
create index node_runs_scan_idx on node_runs (scan_id);
