-- Ads agent, stage 2: an organisation connects one Google Ads account, and an approved plan can be
-- created there as a paused campaign. Markie never enables a campaign and never changes one.

create table google_ads_connections (
  org_id uuid primary key references orgs (id),
  -- The account campaigns are created in. Null while the person is still choosing one.
  customer_id text,
  customer_name text,
  currency text,
  test_account boolean not null default false,
  -- The manager account the chosen account is reached through, when it is not reached directly.
  login_customer_id text,
  -- The Google sign-in, encrypted. It is the only credential kept.
  refresh_token_enc text not null,
  -- Accounts offered while choosing: [{ id, name, currency, test, loginId }]. No tokens.
  choices jsonb not null default '[]',
  -- Google stopped accepting the sign-in: the person has to connect again.
  invalid boolean not null default false,
  connected_by uuid not null,
  connected_at timestamptz not null default now()
);
alter table google_ads_connections enable row level security;
alter table google_ads_connections force row level security;
create policy tenant_isolation on google_ads_connections for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on google_ads_connections to markie_app;

alter table ad_plans
  -- Campaign settings a person chooses before sending: where the ads may show, and the most to pay for a click.
  add column country text not null default 'US',
  add column max_cpc numeric(10, 2) check (max_cpc is null or max_cpc > 0),
  -- Google checked the whole plan without creating anything. Only a check made after the approval,
  -- for the account now connected, allows sending.
  add column checked_at timestamptz,
  add column checked_customer text,
  add column check_error text,
  -- Sending. "sending" is the once-only claim; "unconfirmed" means Google gave no clear answer,
  -- and a person settles it. Markie never sends a plan a second time on its own.
  add column send_status text check (send_status in ('sending', 'sent', 'unconfirmed')),
  add column sent_via text check (sent_via in ('api', 'practice')),
  add column sent_by text,
  add column send_started_at timestamptz,
  add column sent_at timestamptz,
  add column send_error text,
  -- What Google created and where: "customers/123/campaigns/456". Null for a practice send.
  add column remote_campaign text,
  add column remote_customer text,
  add column remote_account_name text;
