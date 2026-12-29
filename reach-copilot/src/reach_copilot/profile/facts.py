"""The shape and limits of confirmed profile facts."""

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from reach_copilot.profile.models import Origin
from reach_copilot.profile.text import make_key, one_line, paragraphs, subreddit_name

MAX_COMPETITORS = 50
MAX_KEYWORDS = 100
MAX_SEARCH_QUERIES = 500
MAX_SUBREDDITS = 100
MAX_FACTS_PER_LIST = 30

clean_term = one_line(100)
clean_query = one_line(200)

Name = Annotated[str, AfterValidator(one_line(200))]
Sentence = Annotated[str, AfterValidator(one_line(500))]
Description = Annotated[str, AfterValidator(paragraphs(3000))]
Term = Annotated[str, AfterValidator(clean_term)]
QueryText = Annotated[str, AfterValidator(clean_query)]
SubredditName = Annotated[str, AfterValidator(subreddit_name)]


class Sourced[T: str](BaseModel):
    """A text and where it came from."""

    model_config = ConfigDict(extra="forbid")

    text: T
    origin: Literal[Origin.WEBSITE, Origin.AI_SUGGESTION, Origin.USER]


def without_repeats(facts: list[Sourced[Sentence]]) -> list[Sourced[Sentence]]:
    first: dict[str, Sourced[Sentence]] = {}
    for fact in facts:
        first.setdefault(make_key(fact.text), fact)
    return list(first.values())


FactList = Annotated[
    list[Sourced[Sentence]],
    Field(max_length=MAX_FACTS_PER_LIST),
    AfterValidator(without_repeats),
]


class ProductFacts(BaseModel):
    model_config = ConfigDict(extra="forbid")

    company_name: Sourced[Name] | None = None
    product_name: Sourced[Name] | None = None
    description: Sourced[Description] | None = None
    category: Sourced[Name] | None = None
    value_proposition: Sourced[Sentence] | None = None
    core_features: FactList = []
    target_audience: FactList = []
    customer_problems: FactList = []
    use_cases: FactList = []
    differentiators: FactList = []
    public_pricing: FactList = []


class ConfirmedProfile(BaseModel):
    """Everything a person approved on the onboarding screen."""

    model_config = ConfigDict(extra="forbid")

    product: ProductFacts
    competitors: list[Sourced[Term]] = Field(default=[], max_length=MAX_COMPETITORS)
    keywords: list[Sourced[Term]] = Field(default=[], max_length=MAX_KEYWORDS)
    search_queries: list[Sourced[QueryText]] = Field(default=[], max_length=MAX_SEARCH_QUERIES)
    subreddits: list[Sourced[SubredditName]] = Field(default=[], max_length=MAX_SUBREDDITS)
