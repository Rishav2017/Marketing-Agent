"""Made-up visits and leads, each with the evidence that its reply really allows.

Only the first reply has a tagged link, so only its numbers can be measured with one.
"""

from datetime import UTC, timedelta

from sqlalchemy import select

from reach_copilot.demo.base import Demo
from reach_copilot.demo.threads import sample_threads
from reach_copilot.models import Role
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.results.models import Evidence, Metric
from reach_copilot.results.router import ResultFields, add_result

VISITS, LEADS = Metric.VISITS, Metric.LEADS
# The thread of the reply, or None for leads that nobody can credit to one. Then the metric, how
# many days ago, the amount and the evidence.
RESULTS = (
    (1, VISITS, 11, 9, Evidence.TAGGED_LINK),
    (1, VISITS, 8, 14, Evidence.TAGGED_LINK),
    (1, VISITS, 4, 6, Evidence.TAGGED_LINK),
    (1, LEADS, 8, 2, Evidence.TAGGED_LINK),
    (1, LEADS, 3, 1, Evidence.TOLD_US),
    (4, VISITS, 6, 5, Evidence.REFERRER),
    (4, VISITS, 2, 3, Evidence.ESTIMATE),
    (None, LEADS, 5, 2, Evidence.OWN_RECORDS),
    (None, LEADS, 1, 1, Evidence.ESTIMATE),
)


def add(demo: Demo) -> None:
    session, publisher = demo.session, demo.access(Role.PUBLISHER)
    numbers = {thread.id: number for number, thread in sample_threads(session).items()}
    replies = {
        numbers.get(reply.thread_id): reply.id
        for reply in session.scalars(select(PublishedReply))
        if reply.thread_id
    }
    today = demo.now.astimezone(UTC).date()
    bodies = [
        ResultFields(
            metric=metric,
            published_reply_id=replies[number] if number else None,
            happened_on=today - timedelta(days=days_ago),
            amount=amount,
            evidence=evidence,
        )
        for number, metric, days_ago, amount, evidence in RESULTS
    ]
    for body in bodies:
        add_result(body, publisher)
