"""The browser tests' own backend and worker must never start on real data or real services."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).parent.parent / "scripts"
SAFE = {
    "REACH_ENVIRONMENT": "test",
    "REACH_DATABASE_URL": "postgresql://reach:reach@localhost:5432/never_used_e2e_test",
    "REACH_REDIS_URL": "redis://localhost:6379/11",
    "REACH_EMAIL_FOLDER": "/nowhere",
}


def check(**changes):
    return subprocess.run(
        [sys.executable, "-c", "from e2e_settings import e2e_settings; e2e_settings()"],
        env={"PATH": os.environ["PATH"], "PYTHONPATH": str(SCRIPTS)} | SAFE | changes,
        capture_output=True,
        text=True,
    )


def test_safe_settings_are_accepted():
    result = check()
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"REACH_DATABASE_URL": "postgresql://reach:reach@localhost/reach"}, "_e2e_test"),
        ({"REACH_DATABASE_URL": "postgresql://a:b@db.example.com/x_e2e_test"}, "this machine"),
        ({"REACH_REDIS_URL": "redis://localhost:6379/0"}, "REDIS_URL"),
        ({"REACH_REDIS_URL": "redis://localhost:6379"}, "REDIS_URL"),
        ({"REACH_ENVIRONMENT": "development"}, "must be test"),
        ({"REACH_ANTHROPIC_API_KEY": "real-key"}, "Unset REACH_ANTHROPIC_API_KEY"),
        (
            {"REACH_LLM_PROVIDER": "anthropic", "REACH_ANTHROPIC_API_KEY": "real-key"},
            "fake providers only",
        ),
        ({"REACH_AI_ENGINES": '{"chatgpt": "real"}'}, "fake providers only"),
        (
            {"REACH_SMTP_HOST": "localhost", "REACH_EMAIL_FROM": "a@example.com"},
            "Unset REACH_SMTP_HOST",
        ),
    ],
)
def test_unsafe_settings_are_refused(changes, reason):
    result = check(**changes)
    assert result.returncode != 0
    assert reason in result.stderr
    assert "real-key" not in result.stderr
