-- Google connection per org (Search Console + Analytics, read-only).
-- The refresh token is stored encrypted by the app (AES-256-GCM); the key is not in the database.

create table google_connections (
  org_id uuid primary key references orgs (id),
  google_email text not null,
  refresh_token_enc text not null,
  scopes text not null,
  connected_by uuid,
  connected_at timestamptz not null default now()
);

alter table google_connections enable row level security;
alter table google_connections force row level security;
create policy tenant_isolation on google_connections for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on google_connections to markie_app;

-- Which Google properties belong to an audited site.
alter table sites add column gsc_site_url text;
alter table sites add column ga_property_id text;
