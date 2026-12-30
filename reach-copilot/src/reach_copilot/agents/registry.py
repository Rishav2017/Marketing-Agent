"""Every agent there is. An agent that is not listed here cannot run."""

from typing import Any

from reach_copilot.agents.contract import Agent
from reach_copilot.replies.agent import REPLY_WRITER, THREAD_RESEARCHER

AGENTS: dict[str, Agent[Any, Any, Any, Any]] = {
    agent.name: agent for agent in (THREAD_RESEARCHER, REPLY_WRITER)
}
