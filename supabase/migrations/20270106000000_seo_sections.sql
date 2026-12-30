-- SEO sections: competitive analysis (a report about any domain) and position tracking.

-- One lookup of a domain: its estimated organic traffic, the keywords it ranks for and its top pages.
-- Keywords and page addresses are text from the web: shown, never obeyed.
create table domain_reports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  domain text not null,
  status text not null default 'queued' check (status in ('queued', 'fetching', 'completed', 'failed')),
  overview jsonb,
  keywords jsonb not null default '[]',
  keywords_total integer,
  pages jsonb not null default '[]',
  error text,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index domain_reports_org_idx on domain_reports (org_id, domain, created_at desc);

-- Keywords an organisation wants to watch its Google position for. Typed by a person.
create table tracked_keywords (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  domain text not null,
  keyword text not null,
  created_at timestamptz not null default now(),
  unique (org_id, domain, keyword)
);

-- One pass over every tracked keyword.
create table position_checks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  status text not null default 'queued' check (status in ('queued', 'checking', 'completed', 'failed')),
  keywords_total integer not null default 0,
  keywords_checked integer not null default 0,
  keywords_failed integer not null default 0,
  error text,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index position_checks_org_idx on position_checks (org_id, created_at desc);

-- Where the domain stood for one keyword in one check. A null position means not in the results looked at.
create table keyword_positions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  check_id uuid not null references position_checks (id) on delete cascade,
  keyword_id uuid not null references tracked_keywords (id) on delete cascade,
  position integer,
  url text,
  checked_at timestamptz not null default now(),
  unique (check_id, keyword_id)
);
create index keyword_positions_keyword_idx on keyword_positions (keyword_id, checked_at desc);

do $$
declare t text;
begin
  foreach t in array array['domain_reports', 'tracked_keywords', 'position_checks', 'keyword_positions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;
