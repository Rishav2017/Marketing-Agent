-- Where a run came from, when another agent's result started it.
-- Today: { "kind": "audit_finding", "auditId": ..., "issueCode": ..., "url": ... }.
-- Null for a run a person started by hand.
alter table runs add column source jsonb;

-- "Which article was started for this page?" is asked by URL, so the link survives a re-audit.
create index runs_source_url_idx on runs (org_id, (source ->> 'url')) where source is not null;
