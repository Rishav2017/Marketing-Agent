"""Each program starts by itself. Other tests import every module first and hide missing ones."""

import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).parents[1] / "scripts"

PROGRAMS = [
    "reach_copilot.main",
    "reach_copilot.jobs.worker",
    "reach_copilot.jobs.scheduler",
    "reach_copilot.demo",
    "reach_copilot.usage.set_plan",
    "reach_copilot.usage.costs",
    "reach_copilot.organization_data.delete_again",
    "e2e_worker",
]


@pytest.mark.parametrize("program", PROGRAMS)
def test_a_program_finds_every_table_it_uses(program):
    # What the first query does: resolve the names of all related tables.
    code = f"import {program}; from sqlalchemy.orm import configure_mappers; configure_mappers()"
    run = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, timeout=120, cwd=SCRIPTS
    )
    assert run.returncode == 0, run.stderr
