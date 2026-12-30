-- A Reddit scan can be stopped by the user while it is searching or rating.
-- Threads it had already rated keep their scores.
alter table reddit_scans drop constraint reddit_scans_status_check;
alter table reddit_scans add constraint reddit_scans_status_check
  check (status in ('queued', 'searching', 'scoring', 'completed', 'failed', 'stopped'));
