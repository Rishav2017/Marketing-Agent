-- An audit can be stopped by the user while it is crawling.
alter table audits drop constraint audits_status_check;
alter table audits add constraint audits_status_check
  check (status in ('queued', 'crawling', 'analysing', 'completed', 'failed', 'stopped'));
