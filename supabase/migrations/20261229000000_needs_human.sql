-- A run whose draft could not be grounded in research stops here for a person to look at.
alter table runs drop constraint runs_status_check;
alter table runs add constraint runs_status_check check (status in (
  'queued', 'researching', 'briefing', 'drafting', 'checking',
  'awaiting_approval', 'publishing', 'published', 'rejected', 'halted', 'failed', 'needs_human'
));

alter table run_artifacts drop constraint run_artifacts_kind_check;
alter table run_artifacts add constraint run_artifacts_kind_check
  check (kind in ('research', 'brief', 'draft', 'claim_check', 'checks', 'report'));
