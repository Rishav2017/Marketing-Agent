-- Scheduler, stage 1: an approved post goes out at a time a person picks, and a calendar shows it.

-- One row per organisation: the time zone its calendar and schedules are read in.
create table org_settings (
  org_id uuid primary key references orgs (id),
  timezone text not null default 'UTC',
  updated_at timestamptz not null default now()
);

-- One row each time a person schedules a post. The row is the truth: the waiting workflow
-- posts only if it can still claim its row at the time, so cancelling is just changing the row.
create table scheduled_posts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  channel text not null check (channel in ('linkedin', 'facebook')),
  -- A row of linkedin_posts or facebook_posts, by channel.
  post_id uuid not null,
  run_at timestamptz not null,
  -- scheduled -> running -> done | missed (nothing was posted) | unclear (the network gave no clear answer). Or cancelled before its time.
  status text not null default 'scheduled' check (status in ('scheduled', 'running', 'done', 'missed', 'unclear', 'cancelled')),
  -- Why it was missed or unclear, in words a person reads.
  reason text,
  -- Who scheduled it: the post goes out as this person (their LinkedIn, or the organisation's Page on their word).
  by_user uuid not null,
  by_email text not null,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
-- A post waits for one time only.
create unique index scheduled_posts_one_waiting on scheduled_posts (channel, post_id) where status in ('scheduled', 'running');
create index scheduled_posts_org_idx on scheduled_posts (org_id, run_at);

do $$
declare t text;
begin
  foreach t in array array['org_settings', 'scheduled_posts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;
