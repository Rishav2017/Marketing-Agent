"""Reads one knowledge source for the demo, in a process of its own like the real one."""

import json
import sys

sys.path[:0] = json.loads(sys.argv.pop())

from e2e_website import made_up_network  # noqa: E402

from reach_copilot.knowledge.child import main  # noqa: E402

main(made_up_network())
