"""Failures that need the real queue. The browser covers others: frontend/e2e/failures.spec.ts."""

import multiprocessing
import time

import test_replies as replies
from redis import Redis
from sqlalchemy import func, select
from test_jobs import running

from reach_copilot.agents import harness
from reach_copilot.db import build_engine
from reach_copilot.jobs.broker import build_broker
from reach_copilot.jobs.models import JobRun
from reach_copilot.providers.fakes import FakeEmbeddings
from reach_copilot.providers.llm import LLM
from reach_copilot.replies import jobs
from reach_copilot.replies.models import ReplyPassage, ReplyRevision
from reach_copilot.replies.writing import TwoDrafts
from reach_copilot.settings import Settings

ai, first, owner, studio = replies.ai, replies.first, replies.owner, replies.studio
add_policy, add_thread, add_fact = replies.add_policy, replies.add_thread, replies.add_fact


def work_until_killed(database_url, redis_url):
    """A worker whose AI answers the research, but never the request for drafts."""

    def hang(kind):
        if kind is TwoDrafts:
            time.sleep(60)

    Settings.model_config["env_file"] = None
    client = replies.ScriptedAI()
    client.while_answering = hang
    harness.build_llm = lambda settings: LLM(client, default_model="test-model")
    harness.build_embeddings = lambda settings: FakeEmbeddings()
    settings = Settings(environment="test", database_url=database_url, redis_url=redis_url)
    broker = build_broker(Redis.from_url(redis_url))
    with running(broker, build_engine(settings), jobs.prepare_reply):
        time.sleep(60)


def wait_until(is_true, what, seconds=30):
    deadline = time.monotonic() + seconds
    while not is_true():
        assert time.monotonic() < deadline, what
        time.sleep(0.05)


def test_drafts_are_finished_once_after_their_worker_is_killed(
    studio, ai, app, engine, session, test_settings
):
    started = studio.start()
    addresses = str(test_settings.database_url), str(test_settings.redis_url)
    worker = multiprocessing.get_context("spawn").Process(target=work_until_killed, args=addresses)
    worker.start()
    try:
        wait_until(lambda: studio.view()["findings"], "the first worker never did the research")
    finally:
        worker.kill()
        worker.join()
    assert studio.view()["drafts"] == []

    queue = app.state.broker
    # Notice the dead worker at once instead of after a minute.
    queue.heartbeat_timeout = 200
    queue.maintenance_chance = 1_000_000
    with running(queue, engine, jobs.prepare_reply):
        wait_until(lambda: len(studio.view()["drafts"]) == 2, "no other worker took over")
        path = f"/api/v1/organizations/{studio.organization.id}/job-runs/{started['id']}"
        wait_until(
            lambda: studio.client.get(path).json()["status"] == "succeeded", "the run never ended"
        )

    assert session.scalar(select(JobRun.attempts)) == 2
    assert session.scalars(select(ReplyRevision.number)).all() == [1, 1]
    assert session.scalar(select(func.count(ReplyPassage.id))) == 1
