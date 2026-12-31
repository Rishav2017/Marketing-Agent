-- Outcomes: what a published thing did, measured over time, keyed to the thing that caused it.
-- One row is one measurement: one artifact, one metric, one day, from one source.

create table outcomes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  -- What caused it. 'unattributed' when a measurement could not be matched to exactly one
  -- artifact: it is kept, never guessed onto one.
  artifact_type text not null check (artifact_type in ('article', 'ad_plan', 'linkedin_post', 'facebook_post', 'x_post', 'unattributed')),
  -- The artifact's id (runs.id, ad_plans.id, a post's id). For 'unattributed': what was measured,
  -- as 'url:<address>' or 'keyword:<tracked_keywords.id>'.
  artifact_id text not null check (char_length(artifact_id) between 1 and 600),
  -- The list of metrics, their units and how each is summarised live in src/outcomes/metrics.ts.
  metric text not null check (metric in (
    'published', 'rank', 'search_clicks', 'search_impressions', 'search_position', 'sessions',
    'ad_impressions', 'ad_clicks', 'ad_spend', 'conversions', 'post_impressions', 'post_engagements')),
  -- What the metric is split by, when one artifact has several values a day (a rank per keyword). '' otherwise.
  dimension text not null default '' check (char_length(dimension) <= 300),
  -- The day the measurement is for, on the source's own calendar (see src/outcomes/metrics.ts).
  day date not null,
  source text not null check (source in ('markie', 'position_check', 'search_console', 'analytics', 'google_ads', 'meta_ads')),
  value numeric(20, 4) not null,
  -- Money only: the ISO currency the value is in. Money is always in minor units (cents).
  currency text check (currency is null or currency ~ '^[A-Z]{3}$'),
  -- 'matched', or why it is unattributed: nothing matched, or more than one artifact did.
  attribution text not null default 'matched' check (attribution in ('matched', 'no_match', 'ambiguous')),
  -- Evidence for a person: the address, the keyword, the candidates of an ambiguous match.
  detail jsonb not null default '{}',
  recorded_at timestamptz not null default now(),
  check ((artifact_type = 'unattributed') = (attribution <> 'matched')),
  -- Keep in step with src/outcomes/metrics.ts: every metric with unit "minor" must be listed here.
  -- A new money metric that is missing from this check fails its inserts.
  check ((metric = 'ad_spend') = (currency is not null)),
  -- Recording the same measurement again replaces it: no duplicates, whatever is re-run.
  unique (org_id, artifact_type, artifact_id, metric, dimension, day, source)
);
create index outcomes_org_day_idx on outcomes (org_id, day desc);
create index outcomes_artifact_idx on outcomes (org_id, artifact_type, artifact_id, metric, day);

alter table outcomes enable row level security;
alter table outcomes force row level security;
create policy tenant_isolation on outcomes for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on outcomes to markie_app;
