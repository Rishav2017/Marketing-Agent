-- Ads agent, stage 1: a Google Search campaign plan a person reviews, edits, approves and imports
-- into Google Ads themselves. Markie touches no ad account and can spend nothing.

create table ad_plans (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  status text not null default 'queued' check (status in ('queued', 'researching', 'writing', 'completed', 'failed')),
  -- A person's decision about the finished plan. Only an approved plan can be downloaded.
  review text not null default 'draft' check (review in ('draft', 'approved')),
  -- Typed by a person: where the ads send people, what that page offers, and what counts as a result.
  page_url text not null,
  offer text not null,
  conversion text not null,
  -- A day, in the currency of the person's Google Ads account. A figure for the plan; nothing is charged.
  daily_budget numeric(10, 2) not null check (daily_budget > 0),
  match_type text not null default 'phrase' check (match_type in ('phrase', 'exact', 'broad')),
  campaign_name text not null,
  -- Search terms the agent started from, and what the keyword data returned for them.
  -- Keywords are text from the web: shown and exported, never obeyed.
  seeds jsonb not null default '[]',
  keywords jsonb not null default '[]',
  negatives jsonb not null default '[]',
  error text,
  workflow_run_id text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create index ad_plans_org_idx on ad_plans (org_id, created_at desc);

-- One ad group: keywords that belong together and the responsive search ad shown for them.
create table ad_groups (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  plan_id uuid not null references ad_plans (id) on delete cascade,
  position integer not null,
  name text not null,
  -- [{ "keyword", "volume", "cpc", "competition" }]
  keywords jsonb not null default '[]',
  headlines jsonb not null default '[]',
  descriptions jsonb not null default '[]',
  -- Things for the person to check, found by rules in code.
  checks jsonb not null default '[]',
  edited boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plan_id, position)
);
create index ad_groups_plan_idx on ad_groups (org_id, plan_id, position);

do $$
declare t text;
begin
  foreach t in array array['ad_plans', 'ad_groups'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;

-- The cost ledger: a row may also belong to an ad plan.
alter table node_runs add column ad_plan_id uuid references ad_plans (id) on delete cascade;
alter table node_runs drop constraint node_runs_one_subject;
alter table node_runs add constraint node_runs_one_subject check (num_nonnulls(run_id, scan_id, linkedin_batch_id, facebook_batch_id, ad_plan_id) = 1);
create index node_runs_ad_plan_idx on node_runs (ad_plan_id);
