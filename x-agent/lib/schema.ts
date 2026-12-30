// Safe to run again. RLS is on with no policies, so if this lives in Supabase
// the public API cannot read any of these tables; only the server can.
const tables = ['users','sessions','login_attempts','x_accounts','profiles','posts','post_stats','notes','news_seen','jobs','ai_calls','api_keys','post_images','email_links'];
export const SCHEMA = `
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  tz text not null default 'UTC',
  posts_per_day int not null default 3 check (posts_per_day between 1 and 5),
  product_url text,
  user_notes text not null default '',
  created_at timestamptz not null default now()
);
alter table users add column if not exists verified boolean not null default false;
create table if not exists email_links (
  token_hash text primary key,
  user_id uuid not null references users on delete cascade,
  kind text not null check (kind in ('reset','verify')),
  expires_at timestamptz not null
);
create table if not exists sessions (
  token_hash text primary key,
  user_id uuid not null references users on delete cascade,
  expires_at timestamptz not null
);
create table if not exists login_attempts (email text not null, at timestamptz not null default now());
create index if not exists login_attempts_i on login_attempts (email, at);
create table if not exists x_accounts (
  user_id uuid primary key references users on delete cascade,
  x_user_id text not null unique,
  username text not null,
  bio text not null default '',
  access_token text not null,
  refresh_token text,
  expires_at timestamptz not null,
  status text not null default 'connected' check (status in ('connected','reconnect')),
  refresh_lock timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists profiles (
  user_id uuid primary key references users on delete cascade,
  data jsonb not null,
  removed jsonb not null default '[]',
  news_pages jsonb not null default '[]',
  updated_at timestamptz not null default now()
);
create table if not exists posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  source text not null check (source in ('ai','x','paste')),
  status text not null check (status in ('draft','approved','publishing','posted','failed','missed','skipped','cancelled','expired')),
  text text not null,
  type text not null default '',
  media_idea text not null default '',
  why text not null default '',
  suggested_time text not null default '',
  needs_review boolean not null default false,
  has_link boolean not null default false,
  approved_text text,
  approved_at timestamptz,
  publish_at timestamptz,
  claimed_at timestamptz,
  attempts int not null default 0,
  posted_at timestamptz,
  x_post_id text,
  error text,
  draft_date text,
  created_at timestamptz not null default now(),
  unique (user_id, x_post_id),
  -- Nothing can be queued or sent unless a person approved this exact text.
  constraint approved_first check (status not in ('approved','publishing') or (approved_at is not null and approved_text = text and publish_at is not null))
);
create index if not exists posts_user on posts (user_id, status);
create index if not exists posts_due on posts (publish_at) where status = 'approved';
create table if not exists post_images (
  post_id uuid primary key references posts on delete cascade,
  bytes bytea not null,
  type text not null,
  alt text not null default '',
  x_media_id text,
  uploaded_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists post_stats (
  post_id uuid not null references posts on delete cascade,
  kind text not null check (kind in ('24h','7d','manual','import')),
  impressions int, likes int, replies int, reposts int, quotes int, bookmarks int, link_clicks int, profile_clicks int,
  read_at timestamptz not null default now(),
  primary key (post_id, kind)
);
create table if not exists notes (
  user_id uuid not null references users on delete cascade,
  week text not null,
  text text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, week)
);
create table if not exists news_seen (
  user_id uuid not null references users on delete cascade,
  url text not null,
  title text not null default '',
  seen_at timestamptz not null default now(),
  primary key (user_id, url)
);
create table if not exists jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  kind text not null check (kind in ('research','drafts')),
  key text not null,
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  step text not null default '',
  attempts int not null default 0,
  run_after timestamptz not null default now(),
  started_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  unique (user_id, kind, key)
);
create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users on delete cascade,
  name text not null,
  key_hash text not null unique,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists ai_calls (user_id uuid not null references users on delete cascade, at timestamptz not null default now());
create index if not exists ai_calls_i on ai_calls (user_id, at);
${tables.map(t => `alter table ${t} enable row level security;`).join('\n')}
`;
