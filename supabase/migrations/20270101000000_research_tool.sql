-- The research tool: one server, connected once by a Markie admin, that finds recent Reddit
-- threads for every organisation's "new threads" scans. Today Dialog's hosted server; later
-- any server that speaks MCP, or a custom source in code.

-- Platform data is read as its own role, so no organisation's session can reach it:
-- markie_app has no policy and no grant on these tables.
do $$
begin
  if not exists (select from pg_roles where rolname = 'markie_platform') then
    create role markie_platform nologin;
  end if;
  execute format('grant markie_platform to %I', current_user);
end $$;

create table research_tool (
  -- At most one row.
  id boolean primary key default true check (id),
  address text not null,
  -- none: an open server on a private network. key: a fixed access key. oauth: a sign-in.
  auth text not null check (auth in ('none', 'key', 'oauth')),
  -- Encrypted by the app (AES-256-GCM); the key is not in the database.
  access_enc text,
  -- A sign-in in progress, encrypted the same way.
  pending_enc text,
  status text not null default 'connected' check (status in ('connected', 'needs_sign_in')),
  -- The last failure, for admins only.
  last_error text,
  updated_by text,
  updated_at timestamptz not null default now()
);

alter table research_tool enable row level security;
alter table research_tool force row level security;
create policy platform_only on research_tool for all to markie_platform using (true) with check (true);
grant select, insert, update, delete on research_tool to markie_platform;

-- ranking: Google searches, places count as rankings. fresh: recent threads from the research tool.
alter table reddit_scans add column kind text not null default 'ranking' check (kind in ('ranking', 'fresh'));
