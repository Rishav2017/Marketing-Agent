-- Chat with the brain. One conversation per organisation. The chat can answer from the
-- results board and add a proposal to the queue; it can never start an agent itself.

create table brain_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  -- A proposal this reply added to the queue, if any.
  proposal_id uuid references brain_proposals (id) on delete set null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  -- Counted in the weekly budget across agents.
  cost_usd numeric(12, 6) not null default 0,
  created_by text,
  created_at timestamptz not null default now(),
  -- Set when the person starts a new chat. The row stays, so its cost still counts.
  cleared_at timestamptz
);
create index brain_messages_org_idx on brain_messages (org_id, created_at);

alter table brain_messages enable row level security;
alter table brain_messages force row level security;
create policy tenant_isolation on brain_messages for all to markie_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on brain_messages to markie_app;
