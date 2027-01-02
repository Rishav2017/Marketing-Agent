-- Brand memory: what the organisation sounds like, and what it tried and how that went.
-- The writing steps read both from here; nothing is worked out again per run.

-- The voice guide, in the organisation's own words. Every save is a new version, so a draft
-- can say which guide it was written with.
create table brand_voices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  version integer not null check (version >= 1),
  guide text not null check (char_length(guide) between 1 and 4000),
  -- Short lists of lines: ["Say 'you'", ...]. The limits are in src/brand/voice.ts.
  always jsonb not null default '[]',
  never jsonb not null default '[]',
  saved_by text not null,
  created_at timestamptz not null default now(),
  unique (org_id, version)
);
alter table brand_voices enable row level security;
alter table brand_voices force row level security;
create policy tenant_isolation on brand_voices for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
-- Versions are added, never changed or removed.
grant select, insert on brand_voices to markie_app;

-- One line per thing that went out: what it was, and a verdict worked out by code from outcomes
-- (src/brand/memory.ts). No model writes here. A line replaces itself when outcomes change.
create table campaign_memory (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  artifact_type text not null check (artifact_type in ('article', 'linkedin_post', 'facebook_post', 'x_post')),
  artifact_id text not null,
  channel text not null check (channel in ('seo', 'linkedin', 'facebook', 'x')),
  -- What it was about: an article's topic, a post's angle.
  subject text not null check (char_length(subject) <= 200),
  keyword text check (char_length(keyword) <= 200),
  tone text check (char_length(tone) <= 60),
  happened_on date not null,
  verdict text not null check (verdict in ('worked', 'flopped', 'mixed', 'early')),
  -- The figures behind the verdict, as a person reads them.
  evidence text not null default '' check (char_length(evidence) <= 400),
  updated_at timestamptz not null default now(),
  unique (org_id, artifact_type, artifact_id)
);
create index campaign_memory_channel_idx on campaign_memory (org_id, channel, verdict, happened_on desc);
alter table campaign_memory enable row level security;
alter table campaign_memory force row level security;
create policy tenant_isolation on campaign_memory for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on campaign_memory to markie_app;
