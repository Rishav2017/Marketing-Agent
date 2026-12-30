"""Measures the targets of the product brief section 25. docs/performance.md explains it.

    uv run python scripts/performance.py fill     # erases and fills the test database
    uv run python scripts/performance.py api      # p50 and p95 of the common endpoints
    uv run python scripts/performance.py serve    # the same server, for the browser

It takes the same REACH_* settings as the browser tests and refuses the same: anything but a local
database ending in _e2e_test, a Redis number other than 0 and fake providers.
"""

import argparse
import os
import random
import subprocess
import sys
import threading
import time
from collections import defaultdict
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from statistics import median, quantiles
from uuid import UUID

import httpx2 as httpx
from alembic import command
from alembic.config import Config
from e2e_settings import e2e_settings
from performance_data import LARGEST, SIZES, Size, email, fill, newest_projects
from sqlalchemy import create_engine, make_url, text

from reach_copilot.db import build_engine, build_owner_engine
from reach_copilot.demo.seed import add_demo
from reach_copilot.redis_client import build_redis
from reach_copilot.settings import Settings

PASSWORD = "correct horse battery"
TARGET_MS = 500


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("task", choices=["fill", "api", "serve"])
    parser.add_argument("--port", type=int, default=8100)
    parser.add_argument("--rounds", type=int, default=40, help="requests of each kind, one person")
    parser.add_argument("--people", type=int, default=20, help="at once")
    parser.add_argument("--seconds", type=int, default=90, help="how long those people work")
    chosen = parser.parse_args()
    settings = e2e_settings()
    if chosen.task == "fill":
        fill_database(settings)
    elif chosen.task == "serve":
        with server(chosen.port) as process:
            process.wait()
    else:
        with server(chosen.port):
            measure(settings, chosen.port, chosen.rounds, chosen.people, chosen.seconds)


def fill_database(settings: Settings) -> None:
    redis = build_redis(settings)
    redis.flushdb()
    redis.close()
    url = make_url(str(settings.database_url))
    admin = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.execute(text(f'DROP DATABASE IF EXISTS "{url.database}" WITH (FORCE)'))
        connection.execute(text(f'CREATE DATABASE "{url.database}"'))
    admin.dispose()
    command.upgrade(Config("alembic.ini"), "head")
    engine, owner = build_engine(settings), build_owner_engine(settings)
    add_demo(engine, settings, PASSWORD)
    fill(engine, owner)
    engine.dispose()
    owner.dispose()


@contextmanager
def server(port: int) -> Iterator[subprocess.Popen[bytes]]:
    """The command of the Dockerfile: one process."""
    process = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "reach_copilot.main:app", "--host", "127.0.0.1"]
        + ["--port", str(port), "--no-proxy-headers", "--no-access-log"],
        stdout=subprocess.DEVNULL,
    )
    try:
        for _ in range(240):
            try:
                if httpx.get(f"http://127.0.0.1:{port}/ready", timeout=5).is_success:
                    break
            except httpx.TransportError:
                pass
            if process.poll() is not None:
                sys.exit("The server stopped. Is the port free?")
            time.sleep(0.25)
        else:
            sys.exit("The server did not start.")
        yield process
    finally:
        process.terminate()
        process.wait(20)


def endpoints(size: Size, threads: list[UUID], published: list[UUID]) -> dict[str, str]:
    base = f"/api/v1/organizations/{size.id}"
    today = datetime.now(UTC).date()
    year = f"first_day={today - timedelta(days=364)}&last_day={today}"
    thread = f"{base}/threads/{random.choice(threads)}"
    week = "{}-W{:02}".format(*today.isocalendar()[:2])
    published_list = f"{base}/published-replies"
    return {
        "me": "/api/v1/auth/me",
        "unread": f"{base}/notifications/unread-count",
        "overview": f"{base}/overview",
        "analytics, 30 days": f"{base}/analytics",
        "over time, 30 days": f"{base}/analytics/over-time",
        "by subreddit, 30 days": f"{base}/analytics/breakdown?by=community",
        "by keyword, 30 days": f"{base}/analytics/breakdown?by=keyword",
        "analytics, year": f"{base}/analytics?{year}",
        "over time, year": f"{base}/analytics/over-time?{year}",
        "by subreddit, year": f"{base}/analytics/breakdown?by=community&{year}",
        "by keyword, year": f"{base}/analytics/breakdown?by=keyword&{year}",
        "by publisher, year": f"{base}/analytics/breakdown?by=publisher&{year}",
        "CSV export, year": f"{base}/analytics/export?{year}",
        "threads by score": f"{base}/threads?sort=score&is_opportunity=true&page_size=25",
        "threads found": f"{base}/threads?sort=found&page_size=25",
        "threads, page 200": f"{base}/threads?sort=found&page_size=25&page=200",
        "threads search": f"{base}/threads?sort=score&page_size=25&search=refunds",
        "threads search, none": f"{base}/threads?page_size=25&search=zzzzzz",
        "thread": thread,
        "thread text": f"{thread}/text",
        "reply": f"{thread}/reply",
        "reply workflow": f"{thread}/reply/workflow",
        "replies": f"{base}/replies?page_size=25",
        "replies search": f"{base}/replies?page_size=25&search=refunds",
        "approval queue": f"{base}/reply-requests?status=pending",
        "published": f"{published_list}?page_size=25",
        "published filters": f"{published_list}/filters",
        "published search": f"{published_list}?page_size=25&search=refunds",
        "published by position": f"{published_list}?page_size=25&sort=position",
        "published reply": f"{published_list}/{random.choice(published)}",
        "visibility engines": f"{base}/visibility/engines",
        "visibility answers": f"{base}/visibility/answers?engine=chatgpt&week={week}",
        "visibility sources": f"{base}/visibility/sources?engine=chatgpt&week={week}",
        "knowledge": f"{base}/knowledge/sources",
        "policies": f"{base}/policies",
        "notifications": f"{base}/notifications",
        "activity": f"{base}/audit-log",
        "usage": f"{base}/usage",
        "discovery": f"{base}/discovery",
    }


# What each step of a person's work asks for at once, and how often it is chosen. Every step also
# asks for "me" and "unread", which the app itself asks for less often.
STEPS = [
    (3, ["overview", "analytics, 30 days", "over time, 30 days", "visibility engines"]),
    (3, ["threads by score"]),
    (1, ["threads search"]),
    (1, ["discovery", "threads found"]),
    (4, ["thread", "thread text", "reply", "reply workflow"]),
    (2, ["replies", "approval queue"]),
    (2, ["published", "published filters"]),
    (1, ["published reply"]),
    (2, ["analytics, 30 days", "over time, 30 days", "by subreddit, 30 days"]),
    (1, ["by keyword, 30 days"]),
    (1, ["analytics, year", "over time, year", "by keyword, year"]),
    (1, ["visibility engines", "visibility answers", "visibility sources"]),
    (1, ["notifications"]),
    (1, ["knowledge"]),
    (1, ["usage"]),
]

Times = dict[str, list[float]]


def measure(settings: Settings, port: int, rounds: int, people: int, seconds: int) -> None:
    redis = build_redis(settings)
    redis.flushdb()  # Forgets the limits that an earlier run used up.
    redis.close()
    owner = build_owner_engine(settings)
    with owner.connect() as connection:
        rows = {}
        for size in SIZES:
            published = connection.execute(
                text(
                    "SELECT id FROM published_replies WHERE organization_id = :org"
                    " ORDER BY published_at DESC LIMIT 50"
                ),
                {"org": size.id},
            ).scalars()
            rows[size.name] = newest_projects(connection, size, 40), list(published)
    owner.dispose()

    def paths(size: Size) -> dict[str, str]:
        return endpoints(size, *rows[size.name])

    print(f"Load before: {load()}")
    with signed_in(port, LARGEST, 0) as client:
        alone: Times = defaultdict(list)
        # In turns, so that a busy moment of the machine does not fall on one endpoint only.
        for turn in range(rounds + 1):
            for name, path in paths(LARGEST).items():
                if name == "CSV export, year" and turn > 25:
                    continue  # It is limited to 30 an hour.
                took = timed_get(client, path)
                if turn:  # The first one also fills caches and opens connections.
                    alone[name].append(took)
    show(f"One person, largest organization, up to {rounds} requests each", alone)
    print(f"Load between: {load()}")

    together: Times = defaultdict(list)
    lock = threading.Lock()
    ready = threading.Barrier(people)

    def work(number: int) -> int:
        # A third of them in the largest organization, the others spread over the rest.
        size = LARGEST if number % 3 == 0 else SIZES[1 + number % (len(SIZES) - 1)]
        choose = random.Random(number)
        done = 0
        with (
            # Every fifth member may open everything.
            signed_in(port, size, number % size.members // 5 * 5, number) as client,
            ThreadPoolExecutor(8) as browser,
        ):
            ready.wait(120)
            time.sleep(choose.uniform(0, 5))
            end = time.monotonic() + seconds
            while time.monotonic() < end:
                [(_, step)] = choose.choices(STEPS, [often for often, _ in STEPS])
                known = paths(size)
                sent = {
                    name: browser.submit(timed_get, client, known[name])
                    for name in ["me", "unread", *step]
                }
                took = {name: request.result() for name, request in sent.items()}
                with lock:
                    for name, milliseconds in took.items():
                        together[name].append(milliseconds)
                done += 1
                time.sleep(choose.uniform(2, 8))
        return done

    with ThreadPoolExecutor(people) as crowd:
        steps = sum(crowd.map(work, range(people)))
    show(f"{people} people at once, {steps} steps in {seconds} seconds", together)
    print(f"Load after: {load()}")


@contextmanager
def signed_in(port: int, size: Size, member: int, visitor: int = 200) -> Iterator[httpx.Client]:
    # Each person has an address of their own, so they do not share the limit on sign-ins.
    headers = {"Origin": os.environ["REACH_WEB_URL"], "X-Forwarded-For": f"10.0.0.{visitor + 1}"}
    # The server closes connections that are idle for 5 seconds, so this gives them up before.
    limits = httpx.Limits(keepalive_expiry=3)
    base = f"http://127.0.0.1:{port}"
    with httpx.Client(base_url=base, headers=headers, timeout=60, limits=limits) as client:
        person = {"email": email(size, member), "password": PASSWORD}
        client.post("/api/v1/auth/sign-in", json=person).raise_for_status()
        yield client


def timed_get(client: httpx.Client, path: str) -> float:
    """Milliseconds until the whole answer is here."""
    start = time.perf_counter()
    answer = client.get(path)
    took = (time.perf_counter() - start) * 1000
    if not answer.is_success:
        raise RuntimeError(f"{path} answered {answer.status_code}: {answer.text[:300]}")
    return took


def show(title: str, times: Times) -> None:
    print(f"\n{title}\n{'':26}{'p50':>8}{'p95':>8}{'most':>8}{'count':>7}   (ms)")
    everything = [took for each in times.values() for took in each]
    for name, each in [*times.items(), ("all together", everything)]:
        p95 = quantiles(each, n=20, method="inclusive")[-1] if len(each) > 1 else each[0]
        miss = "  MISSES THE TARGET" if p95 >= TARGET_MS else ""
        print(f"{name:26}{median(each):8.0f}{p95:8.0f}{max(each):8.0f}{len(each):7}{miss}")
    print(flush=True)


def load() -> str:
    averages = ", ".join(f"{average:.1f}" for average in os.getloadavg())
    return f"{averages} on {os.cpu_count()} processors, {datetime.now():%H:%M}"


if __name__ == "__main__":
    main()
