-- What taking one network (X) live surfaced, added to the shared posting tables first.

-- Why a network refused a post, as a kind the app can act on (src/social/publish.ts), and what
-- looking for an "unconfirmed" post on the network found: {"result": "none" | "suggested",
-- "checkedAt": ..., "checks": n, "url": ..., "remoteId": ...}. Reconciling only reads; it never sends.
alter table linkedin_posts add column publish_error_kind text, add column reconcile jsonb;
alter table facebook_posts add column publish_error_kind text, add column reconcile jsonb;
alter table x_posts add column publish_error_kind text, add column reconcile jsonb;

alter table x_connections
  -- X said posting may resume at this time (the latest of the limits that were used up). No post is claimed before it.
  add column limited_until timestamptz,
  -- Set while one request is renewing the access token, so two posts never renew with the same refresh token.
  add column refresh_started_at timestamptz;

-- A scheduled post that met a rate limit is tried once more at the time the network gave.
alter table scheduled_posts add column attempts integer not null default 0;
