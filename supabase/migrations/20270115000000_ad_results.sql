-- Ads agent, stage 4: how a campaign Markie created is doing. Read from the ad platform, never written to it.

-- One row per day of the last 30, in the ad account's time zone and currency. Days without activity are zeros.
create table ad_result_days (
  plan_id uuid not null references ad_plans (id) on delete cascade,
  org_id uuid not null references orgs (id),
  day date not null,
  impressions bigint not null default 0 check (impressions >= 0),
  clicks bigint not null default 0 check (clicks >= 0),
  spend numeric(14, 2) not null default 0 check (spend >= 0),
  primary key (plan_id, day)
);

-- The same 30 days in total for each part of the campaign: an ad group or a keyword (Google), an ad (Meta).
create table ad_result_parts (
  plan_id uuid not null references ad_plans (id) on delete cascade,
  org_id uuid not null references orgs (id),
  kind text not null check (kind in ('group', 'keyword', 'ad')),
  -- The platform's own id for the part.
  ref text not null,
  label text not null,
  impressions bigint not null default 0 check (impressions >= 0),
  clicks bigint not null default 0 check (clicks >= 0),
  spend numeric(14, 2) not null default 0 check (spend >= 0),
  primary key (plan_id, kind, ref)
);

do $$
declare t text;
begin
  foreach t in array array['ad_result_days', 'ad_result_parts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;

alter table ad_plans
  -- When the numbers were last read successfully, and the last attempt (limits how often a person can ask).
  add column results_at timestamptz,
  add column results_tried_at timestamptz,
  -- Whether the campaign is on, as Markie reads it, and the platform's own words for it.
  add column results_state text check (results_state in ('paused', 'running', 'review', 'issues', 'removed')),
  add column results_detail text,
  -- Why the last read failed. The numbers from the last good read stay.
  add column results_error text,
  -- 'practice': the numbers are made up for trying the screen, and came from nowhere.
  add column results_via text check (results_via in ('api', 'practice'));
