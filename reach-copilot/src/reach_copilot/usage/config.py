"""Reading plans.toml and prices.toml, or the files that replace them."""

import re
import tomllib
from datetime import date
from decimal import Decimal
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Self

import structlog
from pydantic import BaseModel, ConfigDict, Field, NonNegativeInt, model_validator

from reach_copilot.providers.uses import Attempt, TokenUsage
from reach_copilot.settings import Settings
from reach_copilot.usage.meters import Meter

FOLDER = Path(__file__).parent
MILLION = 1_000_000
Dollars = Annotated[Decimal, Field(ge=0)]

log = structlog.get_logger(__name__)


class Entry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Money(Entry):
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
    per_month: Annotated[Decimal, Field(ge=0)]


class Plan(Entry):
    name: Annotated[str, Field(min_length=1, max_length=40)]
    prices: dict[Annotated[str, Field(pattern=r"^(default|[A-Z]{2})$")], Money]
    limits: dict[Meter, NonNegativeInt]

    @model_validator(mode="after")
    def require_everything(self) -> Self:
        if missing := set(Meter) - set(self.limits):
            raise ValueError(f"limits are missing: {', '.join(sorted(missing))}")
        if "default" not in self.prices:
            raise ValueError("a default price is missing")
        return self

    def price_in(self, country: str) -> Money:
        """`country` is an ISO 3166 code, such as "IN"."""
        return self.prices.get(country, self.prices["default"])


class Plans(Entry):
    default: str
    plans: dict[Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,39}$")], Plan]

    @model_validator(mode="after")
    def require_default(self) -> Self:
        if self.default not in self.plans:
            raise ValueError("the default plan is not in the list")
        return self

    def find(self, code: str | None) -> tuple[str, Plan]:
        """The plan an organization was given, or else the default one."""
        if code is not None and code not in self.plans:
            log.error("plan_not_configured", plan=code)
        chosen = code if code in self.plans else self.default
        assert chosen is not None
        return chosen, self.plans[chosen]


class LongPrompt(Entry):
    over: NonNegativeInt
    input: Dollars
    output: Dollars


class Price(Entry):
    model: str
    since: date
    per_call: Dollars | None = None
    input: Dollars | None = None
    output: Dollars = Decimal(0)
    long_prompt: LongPrompt | None = None

    @model_validator(mode="after")
    def require_a_price(self) -> Self:
        if self.per_call is None and self.input is None:
            raise ValueError("give per_call or input")
        return self

    def cost(self, usage: TokenUsage | None) -> Decimal | None:
        """None if it cannot be known."""
        fixed = self.per_call or Decimal(0)
        if self.input is None:
            return fixed
        if usage is None:
            return None
        input_price, output_price = self.input, self.output
        if self.long_prompt and usage.input_tokens > self.long_prompt.over:
            input_price, output_price = self.long_prompt.input, self.long_prompt.output
        tokens = usage.input_tokens * input_price + usage.output_tokens * output_price
        return fixed + tokens / MILLION


class Prices(Entry):
    prices: list[Price]

    def find(self, model: str, day: date) -> Price | None:
        # Some models answer under a dated name, such as claude-haiku-4-5-20251001.
        for name in (model, re.sub(r"-\d{8}$", "", model)):
            valid = [price for price in self.prices if price.model == name and price.since <= day]
            if valid:
                return max(valid, key=lambda price: price.since)
        return None

    def cost(self, attempts: tuple[Attempt, ...], day: date) -> Decimal | None:
        """Of all attempts together. None if the cost of any of them is not known."""
        total = Decimal(0)
        for attempt in attempts:
            price = self.find(attempt.model, day)
            cost = price.cost(attempt.usage) if price else None
            if cost is None:
                return None
            total += cost
        return total


@lru_cache(maxsize=8)
def read_plans(path: Path) -> Plans:
    return Plans.model_validate(read_toml(path))


@lru_cache(maxsize=8)
def read_prices(path: Path) -> Prices:
    return Prices.model_validate(read_toml(path))


def read_toml(path: Path) -> dict[str, object]:
    return tomllib.loads(path.read_text(), parse_float=Decimal)


def plans(settings: Settings) -> Plans:
    return read_plans(settings.plans_file or FOLDER / "plans.toml")


def prices(settings: Settings) -> Prices:
    return read_prices(settings.prices_file or FOLDER / "prices.toml")


def check_files(settings: Settings) -> None:
    """Fail when the app starts, not at the first paid call."""
    plans(settings)
    prices(settings)
