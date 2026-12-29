-- SEO audit: a site is crawled, checks run over the crawled pages, findings are stored.

create table sites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  domain text not null,
  created_at timestamptz not null default now(),
  unique (org_id, domain)
);

create table audits (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  site_id uuid not null references sites (id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'crawling', 'analysing', 'completed', 'failed')),
  max_pages integer not null,
  crawl_task_id text,
  pages_crawled integer not null default 0,
  site_info jsonb,
  health_score integer,
  theme_scores jsonb,
  error text,
  workflow_run_id text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table crawled_pages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  audit_id uuid not null references audits (id) on delete cascade,
  url text not null,
  status_code integer not null,
  data jsonb not null,
  unique (audit_id, url)
);

create table audit_findings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references orgs (id),
  audit_id uuid not null references audits (id) on delete cascade,
  theme text not null,
  severity text not null check (severity in ('error', 'warning', 'notice')),
  issue_code text not null,
  url text, -- null for site-wide findings
  detail text not null default ''
);
create index audit_findings_audit_idx on audit_findings (audit_id, issue_code);

do $$
declare t text;
begin
  foreach t in array array['sites', 'audits', 'crawled_pages', 'audit_findings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy tenant_isolation on %I for all to markie_app
         using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to markie_app', t);
  end loop;
end $$;
