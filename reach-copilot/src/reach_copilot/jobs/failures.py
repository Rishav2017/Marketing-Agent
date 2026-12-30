"""Records jobs that ran out of retries."""

from typing import Any

import structlog
from dramatiq import Broker, MessageProxy, Middleware

from reach_copilot.monitoring import report_error

log = structlog.get_logger(__name__)


class ReportFailures(Middleware):
    def after_process_message(
        self,
        broker: Broker,
        message: MessageProxy,
        *,
        result: Any = None,
        exception: BaseException | None = None,
    ) -> None:
        # Retries marks a message as failed only when no attempts are left.
        if exception is not None and message.failed:
            log.error(
                "job_failed",
                job=message.actor_name,
                message_id=message.message_id,
                exc_info=exception,
            )
            report_error(exception, job=message.actor_name)
