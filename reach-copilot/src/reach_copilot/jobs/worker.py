"""Runs background jobs. Start with: dramatiq --skip-logging reach_copilot.jobs.worker:setup"""

import dramatiq

from reach_copilot.agents.drafts import work_on_task
from reach_copilot.auth.jobs import delete_expired_sessions
from reach_copilot.db import build_engine
from reach_copilot.discovery.fresh import find_fresh_threads, start_daily_fresh_scans
from reach_copilot.discovery.ranking import scan_rankings, start_weekly_ranking_scans
from reach_copilot.email import build_mailer
from reach_copilot.email_queue import email_job
from reach_copilot.jobs.broker import build_broker
from reach_copilot.jobs.job import Job, declare_jobs
from reach_copilot.knowledge.indexing import index_version
from reach_copilot.logs import configure_logging
from reach_copilot.monitoring import configure_monitoring
from reach_copilot.notifications.jobs import (
    delete_old_notifications,
    email_organization_members,
    send_notification_emails,
)
from reach_copilot.organization_data.deletion import forget_organization
from reach_copilot.organization_data.export import delete_old_exports, export_organization
from reach_copilot.policies.jobs import propose_policy
from reach_copilot.profile.suggestions import delete_old_suggestions, suggest_profile
from reach_copilot.redis_client import build_redis
from reach_copilot.replies.automatic import draft_best_threads
from reach_copilot.replies.jobs import (
    check_revision,
    prepare_reply,
    prepare_reply_unasked,
    rewrite_draft,
)
from reach_copilot.replies.reminders import remind_publishers, start_status_reminders
from reach_copilot.scoring.jobs import (
    recalculate_scores,
    score_added_text,
    score_threads,
    start_daily_scoring,
)
from reach_copilot.settings import Settings
from reach_copilot.threads.text_intake import delete_old_thread_text
from reach_copilot.usage.config import check_files
from reach_copilot.visibility.runs import (
    check_visibility,
    delete_old_answers,
    start_weekly_visibility_checks,
)

# Every job the workers can run, besides sending email, which needs the settings.
JOBS: list[Job] = [
    work_on_task,
    prepare_reply,
    prepare_reply_unasked,
    draft_best_threads,
    rewrite_draft,
    check_revision,
    start_status_reminders,
    remind_publishers,
    delete_expired_sessions,
    send_notification_emails,
    email_organization_members,
    delete_old_notifications,
    suggest_profile,
    delete_old_suggestions,
    propose_policy,
    check_visibility,
    start_weekly_visibility_checks,
    score_threads,
    start_daily_scoring,
    recalculate_scores,
    score_added_text,
    index_version,
    scan_rankings,
    start_weekly_ranking_scans,
    find_fresh_threads,
    start_daily_fresh_scans,
    delete_old_thread_text,
    delete_old_answers,
    export_organization,
    delete_old_exports,
    forget_organization,
]


def setup() -> None:
    settings = Settings()
    configure_logging(settings)
    configure_monitoring(settings)
    check_files(settings)
    broker = build_broker(build_redis(settings))
    jobs = [*JOBS, email_job(settings)]
    declare_jobs(broker, build_engine(settings), jobs, build_mailer(settings))
    dramatiq.set_broker(broker)
