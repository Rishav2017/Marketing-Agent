-- LinkedIn practice mode: a post "sent" while practising never reached LinkedIn, and says so for good.
alter table linkedin_posts drop constraint linkedin_posts_posted_via_check;
alter table linkedin_posts add constraint linkedin_posts_posted_via_check check (posted_via in ('manual', 'api', 'practice'));
