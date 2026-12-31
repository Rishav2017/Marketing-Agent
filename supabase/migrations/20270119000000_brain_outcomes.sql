-- The brain orders open suggestions by what this organisation's own outcomes show.
-- priority: 0 unless an outcome raised it. priority_reason: the outcome figures that raised it, for a person to read.
alter table brain_proposals
  add column priority integer not null default 0 check (priority between 0 and 100),
  add column priority_reason text check (priority_reason is null or char_length(priority_reason) <= 400);
