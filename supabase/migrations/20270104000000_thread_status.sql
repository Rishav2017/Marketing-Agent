-- What a person decided about a Reddit thread. A scan that finds the thread again
-- leaves this alone.
alter table reddit_threads
  add column status text not null default 'new' check (status in ('new', 'saved', 'replied', 'dismissed')),
  add column status_by text,
  add column status_at timestamptz,
  -- The person's own comment in the thread, when they gave its link.
  add column reply_url text;

create index reddit_threads_status_idx on reddit_threads (org_id, status);
