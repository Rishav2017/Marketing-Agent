"""The real background worker for the browser tests, with a made-up website, AI and search.

scripts/e2e_backend.py starts it.
"""

import sys
from pathlib import Path

from e2e_ai import ScriptedAI, ScriptedSearch
from e2e_settings import e2e_settings
from e2e_website import made_up_network

from reach_copilot.jobs import worker
from reach_copilot.knowledge import isolation
from reach_copilot.profile import suggestions
from reach_copilot.providers import build


def setup() -> None:
    e2e_settings()
    suggestions.Network = made_up_network
    isolation.COMMAND = [sys.executable, "-I", str(Path(__file__).with_name("e2e_website.py"))]
    build.FakeLLMClient = ScriptedAI
    build.FakeSearch = ScriptedSearch
    worker.setup()
