"""Run the real backend and worker for the browser tests, on a scratch database erased first.

The tests start this themselves. See frontend/playwright.config.ts for the settings.
The scheduler is not started: no test needs it, and its jobs would run in between.
"""

import os
import signal
import subprocess
import sys
from pathlib import Path
from threading import Event, Thread

import uvicorn
from alembic import command
from alembic.config import Config
from e2e_settings import e2e_settings
from sqlalchemy import create_engine, make_url, text

from reach_copilot.db import build_engine
from reach_copilot.demo.seed import add_demo
from reach_copilot.redis_client import build_redis

settings = e2e_settings()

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
engine = build_engine(settings)
add_demo(engine, settings, os.environ["E2E_DEMO_PASSWORD"])
engine.dispose()

WORKER = ["--skip-logging", "--processes", "1", "--threads", "4", "e2e_worker:setup"]
log_path = Path(os.environ["E2E_WORKER_LOG"])
log_path.parent.mkdir(parents=True, exist_ok=True)
with log_path.open("w") as log:
    worker = subprocess.Popen(
        [sys.executable, "-m", "dramatiq", "--path", str(Path(__file__).parent), *WORKER],
        stdout=log,
        stderr=subprocess.STDOUT,
    )
stopping = Event()


def stop_with_worker() -> None:
    """Without a worker, every test that waits for a job would only time out."""
    code = worker.wait()
    if not stopping.is_set():
        print(f"The worker stopped with exit code {code}. See {log_path}", file=sys.stderr)
        os.kill(os.getpid(), signal.SIGTERM)


Thread(target=stop_with_worker, daemon=True).start()
# uvicorn sends itself the signal again when it is done. This way the worker is still stopped.
signal.signal(signal.SIGTERM, lambda *_: sys.exit())
try:
    # Named, not imported above, because importing it builds the app.
    uvicorn.run("reach_copilot.main:app", host="127.0.0.1", port=int(os.environ["PORT"]))
finally:
    stopping.set()
    worker.terminate()
    try:
        worker.wait(10)
    except subprocess.TimeoutExpired:
        worker.kill()
