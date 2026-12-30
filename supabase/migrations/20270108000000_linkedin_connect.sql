-- LinkedIn agent, stage 2: a person connects their own LinkedIn account and posts an approved post to it.

-- One LinkedIn account per Markie user. The access token is encrypted before it is written.
create table linkedin_connections (
  org_id uuid not null references orgs (id),
  user_id uuid not null,
  -- LinkedIn's id for the member, from its sign-in. The author of what is posted.
  member_sub text not null,
  member_name text not null,
  access_token_enc text not null,
  scopes text not null,
  -- LinkedIn gives no way to renew: after this the person connects again.
  expires_at timestamptz not null,
  connected_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
alter table linkedin_connections enable row level security;
alter table linkedin_connections force row level security;
create policy tenant_isolation on linkedin_connections for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on linkedin_connections to markie_app;

-- "posting": claimed, the call to LinkedIn is on its way. "unconfirmed": LinkedIn's answer never
-- arrived, so only a person can say whether it went out. Neither is ever retried automatically.
alter table linkedin_posts drop constraint linkedin_posts_status_check;
alter table linkedin_posts add constraint linkedin_posts_status_check
  check (status in ('draft', 'approved', 'posting', 'unconfirmed', 'posted', 'dismissed'));
-- How it was posted: by hand on LinkedIn, or by Markie through LinkedIn's API.
alter table linkedin_posts add column posted_via text check (posted_via in ('manual', 'api'));
alter table linkedin_posts add column linkedin_urn text;
alter table linkedin_posts add column posted_by_user uuid;
alter table linkedin_posts add column publish_started_at timestamptz;
alter table linkedin_posts add column publish_error text;
create index linkedin_posts_publish_idx on linkedin_posts (org_id, posted_by_user, publish_started_at desc);
