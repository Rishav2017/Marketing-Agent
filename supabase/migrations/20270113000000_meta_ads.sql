-- Ads agent, stage 3 part A: a Meta (Facebook and Instagram) ad plan a person reviews and approves.
-- No ad account is touched. A plan is a plan: Meta plans share ad_plans with the Google Search ones.

alter table ad_plans
  add column network text not null default 'google' check (network in ('google', 'meta')),
  -- Meta: the button under the ad, one of Meta's call-to-action types.
  add column cta text;
create index ad_plans_network_idx on ad_plans (org_id, network, created_at desc);

-- One variation of the ad: the text above the image, the headline under it, and an optional line below that.
create table meta_ads (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  plan_id uuid not null references ad_plans (id) on delete cascade,
  position integer not null,
  primary_text text not null,
  headline text not null,
  description text not null default '',
  -- Things for the person to check, found by rules in code.
  checks jsonb not null default '[]',
  edited boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plan_id, position)
);
create index meta_ads_plan_idx on meta_ads (org_id, plan_id, position);

-- The one image a plan's ads use, uploaded by a person. Kept in the database so it is tenant-isolated like everything else.
create table meta_ad_images (
  plan_id uuid primary key references ad_plans (id) on delete cascade,
  org_id uuid not null references orgs (id),
  mime text not null check (mime in ('image/jpeg', 'image/png')),
  width integer not null check (width > 0),
  height integer not null check (height > 0),
  size integer not null check (size > 0),
  bytes bytea not null,
  uploaded_by text not null,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['meta_ads', 'meta_ad_images'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;
