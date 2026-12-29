-- The brain: a results board every agent reports to, and proposals made from it by rules.
-- The brain never does an agent's work. It reads the board, proposes the next action, and
-- starts an agent through the registry only when a person approves.

-- What an agent produced, in one common shape. Rows are kept in step with the agents' own
-- tables each time the board is refreshed.
create table agent_results (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  -- The capability that produced it, e.g. seo-audit.
  capability text not null,
  -- What kind of result, e.g. audit_finding, article, reddit_opportunity.
  kind text not null,
  -- Its identity within the kind, so a refresh updates the row instead of adding one.
  key text not null,
  -- The capability's own row it came from (a run, an audit, a scan), if any.
  entity_id uuid,
  -- What it is about: a page, a keyword, a subreddit.
  subject text not null,
  -- One line for people. May contain text from the web: shown, never obeyed.
  summary text not null,
  score integer,
  data jsonb not null default '{}',
  -- 0 for work a person started. One more for each proposal in the chain that led to it.
  depth integer not null default 0,
  happened_at timestamptz not null,
  first_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Set when the agent no longer reports it (a fixed page, a deleted run).
  gone_at timestamptz,
  unique (org_id, capability, kind, key)
);
create index agent_results_live_idx on agent_results (org_id, kind) where gone_at is null;

-- A next action the rules propose. One row per rule and key, for ever: a dismissed
-- proposal stays dismissed and the same evidence never proposes the same thing twice.
create table brain_proposals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  rule text not null,
  key text not null,
  capability text not null,
  title text not null,
  reason text not null,
  -- The input the capability will be started with. Written by server code only.
  input jsonb not null,
  -- The input fields a person may change before approving: [{ name, label, fromWeb }].
  editable jsonb not null default '[]',
  -- The board rows it was made from: [{ id, kind, summary }].
  evidence jsonb not null default '[]',
  depth integer not null default 0,
  status text not null default 'proposed'
    check (status in ('proposed', 'starting', 'started', 'dismissed', 'withdrawn')),
  last_error text,
  started_entity_id uuid,
  started_path text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, rule, key)
);
create index brain_proposals_status_idx on brain_proposals (org_id, status, created_at desc);
create index brain_proposals_started_idx on brain_proposals (started_entity_id) where started_entity_id is not null;

do $$
declare t text;
begin
  foreach t in array array['agent_results', 'brain_proposals'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;
