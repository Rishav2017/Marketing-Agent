-- Ads agent, stage 3 part B: an organisation connects one Meta ad account and one Facebook Page,
-- and an approved Meta plan can be created there as a paused campaign. Markie never enables one.

create table meta_ads_connections (
  org_id uuid primary key references orgs (id),
  -- The ad account campaigns are created in (digits, without "act_") and the Page the ads run as.
  -- Both null while the person is still choosing.
  account_id text,
  account_name text,
  currency text,
  page_id text,
  page_name text,
  -- The Facebook sign-in, encrypted. It lasts about 60 days. It is the only credential kept.
  token_enc text not null,
  -- What was offered while choosing: [{ id, name, currency }] and [{ id, name }]. No tokens.
  accounts jsonb not null default '[]',
  pages jsonb not null default '[]',
  -- Meta stopped accepting the sign-in: the person has to connect again.
  invalid boolean not null default false,
  connected_by uuid not null,
  connected_at timestamptz not null default now(),
  check ((account_id is null) = (page_id is null))
);
alter table meta_ads_connections enable row level security;
alter table meta_ads_connections force row level security;
create policy tenant_isolation on meta_ads_connections for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on meta_ads_connections to markie_app;

-- Meta creates a campaign in several requests, not one. "stopped" means some of them are done and
-- one was refused: a person fixes the cause and continues from there.
alter table ad_plans drop constraint ad_plans_send_status_check;
alter table ad_plans add constraint ad_plans_send_status_check check (send_status in ('sending', 'sent', 'unconfirmed', 'stopped'));
-- What has been created so far, so a continued send never creates anything twice:
-- { attempt, tries: { step: n }, campaign, adset, imageHash, ads: { <meta_ads.id>: { creative, ad } } }
alter table ad_plans add column send_progress jsonb;
