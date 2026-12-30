"""The platforms we support. Each one has an adapter holding what is special about it."""

from reach_copilot.platforms.base import Platform, PlatformAdapter
from reach_copilot.platforms.reddit import RedditAdapter

ADAPTERS: dict[Platform, PlatformAdapter] = {
    Platform.REDDIT: RedditAdapter(),
}


def get_adapter(platform: str) -> PlatformAdapter:
    """Takes a `Platform` or its name, as threads store it."""
    return ADAPTERS[Platform(platform)]
