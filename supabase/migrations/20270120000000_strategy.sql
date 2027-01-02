-- The organisation's strategy: what it is trying to achieve and how effort is split across channels.
-- Every save is a new version, so a suggestion can say which strategy it was ordered by.
-- It guides the order of suggestions only. It starts nothing and caps no spending.
create table strategies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  version integer not null check (version >= 1),
  -- The list of goals and what each means is in src/strategy/strategy.ts.
  goal text not null check (goal in ('search_traffic', 'signups', 'awareness', 'community', 'thought_leadership')),
  -- The target in the organisation's own words. For people; no rule reads it.
  target text not null default '' check (char_length(target) <= 200),
  -- Share of effort per channel, whole numbers that add up to 100: {"seo": 40, "reddit": 10, ...}.
  split jsonb not null,
  audience_role text not null default '' check (char_length(audience_role) <= 300),
  audience_company text not null default '' check (char_length(audience_company) <= 300),
  audience_problem text not null default '' check (char_length(audience_problem) <= 300),
  positioning text not null default '' check (char_length(positioning) <= 600),
  -- Filled in when brand voice becomes a record of its own.
  brand_voice_ref text,
  saved_by text not null,
  created_at timestamptz not null default now(),
  unique (org_id, version)
);
alter table strategies enable row level security;
alter table strategies force row level security;
create policy tenant_isolation on strategies for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
-- Versions are added, never changed or removed.
grant select, insert on strategies to markie_app;

-- How a suggestion is ordered: first by tier (1 = serves the strategy's goal), then by priority.
-- priority is the outcome boost plus the strategy boost; src/brain/strategy.ts keeps the largest
-- possible sum far below the limit of 100 and clamps it, so a legitimate sum cannot fail an insert.
alter table brain_proposals
  add column tier smallint not null default 0 check (tier in (0, 1)),
  add column strategy_version integer;
