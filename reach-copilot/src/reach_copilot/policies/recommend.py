"""Turns the AI's untrusted proposal into a safe recommendation for an Admin.

A proposal can make a policy stricter with little proof. It can only permit something with
rule text that is real, is about that subject and is not contradicted elsewhere in the rules.
The package description lists what each doubtful combination becomes.
"""

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

from pydantic import BaseModel, ConfigDict

from reach_copilot.policies.policy import (
    AiContent,
    Conclusion,
    DisclosureRule,
    LinkRule,
    Minimum,
    MinimumStatus,
    Outcome,
    PolicyProposal,
    ProposedMinimum,
    ProposedOutcome,
    Statement,
    Strictness,
    SubredditPolicy,
    Topic,
)
from reach_copilot.policies.rules_text import (
    RulesText,
    Subject,
    ages_in_days,
    is_about,
    plain_numbers,
)

# Raise this whenever a change in this package could change a stored recommendation.
POLICY_RULES_VERSION = 1

NO_QUOTE = "The AI gave no rule text that supports this."


class Reason(BaseModel):
    model_config = ConfigDict(frozen=True)

    topic: Topic
    message: str
    needs_review: bool


class Recommendation(BaseModel):
    """A suggestion only. Drafting needs a `ConfirmedPolicy`."""

    model_config = ConfigDict(frozen=True)

    policy: SubredditPolicy
    reasons: tuple[Reason, ...]
    rules_version: int = POLICY_RULES_VERSION

    @property
    def needs_review(self) -> frozenset[Topic]:
        """The parts the rules did not settle, for a person to decide."""
        return frozenset(reason.topic for reason in self.reasons if reason.needs_review)


def recommend_policy(proposal: PolicyProposal | None, rules_text: str) -> Recommendation:
    """Pass None when there is no AI answer. Everything is then left for the Admin."""
    return _Reader(RulesText(rules_text)).read(proposal or _NOTHING_KNOWN)


_NOTHING_KNOWN = PolicyProposal(
    strictness=Conclusion(value=Strictness.HIGH),
    outcome=Conclusion(value=ProposedOutcome.UNCLEAR),
    mention_conditions=(),
    self_promotion_limits=(),
    promotional_thread=None,
    ai_content=Conclusion(value=AiContent.UNCLEAR),
    disclosure=Conclusion(value=DisclosureRule.UNCLEAR),
    disclosure_details=(),
    links=Conclusion(value=LinkRule.UNCLEAR),
    link_conditions=(),
    min_account_age_days=Conclusion(value=None),
    min_karma=Conclusion(value=None),
)


@dataclass
class _Reader:
    rules: RulesText
    reasons: list[Reason] = field(default_factory=list)

    def read(self, proposal: PolicyProposal) -> Recommendation:
        strictness = self._strictness(proposal.strictness)
        conditions = self._statements(Topic.MENTION_CONDITIONS, proposal.mention_conditions)
        limits = self._statements(Topic.SELF_PROMOTION_LIMITS, proposal.self_promotion_limits)
        threads = self._statements(
            Topic.PROMOTIONAL_THREAD,
            () if proposal.promotional_thread is None else (proposal.promotional_thread,),
        )
        policy = SubredditPolicy(
            strictness=strictness,
            outcome=self._outcome(proposal, strictness.value, conditions + limits, threads),
            mention_conditions=conditions,
            self_promotion_limits=limits,
            promotional_thread=threads[0] if threads else None,
            ai_content=self._ai_content(proposal.ai_content),
            disclosure=self._disclosure(proposal.disclosure),
            disclosure_details=self._statements(
                Topic.DISCLOSURE_DETAILS, proposal.disclosure_details
            ),
            links=self._links(proposal),
            link_conditions=self._statements(Topic.LINK_CONDITIONS, proposal.link_conditions),
            min_account_age_days=self._minimum(
                Topic.MIN_ACCOUNT_AGE_DAYS,
                proposal.min_account_age_days,
                Subject.ACCOUNT_AGE,
                ages_in_days,
            ),
            min_karma=self._minimum(
                Topic.MIN_KARMA, proposal.min_karma, Subject.KARMA, plain_numbers
            ),
        )
        return Recommendation(policy=policy, reasons=tuple(self.reasons))

    def _strictness(self, proposed: Conclusion[Strictness]) -> Conclusion[Strictness]:
        quotes = self._proof(proposed.quotes)
        if quotes and self._distrust() is None:
            self._settled(Topic.STRICTNESS, "The rules support this level.")
            return Conclusion(value=proposed.value, quotes=quotes)
        self._unsettled(
            Topic.STRICTNESS, "The level is not proven, so the rules are treated as strict."
        )
        if proposed.value is Strictness.VERY_HIGH:
            return Conclusion(value=Strictness.VERY_HIGH, quotes=quotes)
        return Conclusion(value=Strictness.HIGH)

    def _outcome(
        self,
        proposal: PolicyProposal,
        strictness: Strictness,
        terms: tuple[Statement, ...],
        threads: tuple[Statement, ...],
    ) -> Conclusion[Outcome]:
        proposed = proposal.outcome.value
        quotes = self._proof(proposal.outcome.quotes)

        if proposed is ProposedOutcome.SKIP:
            if quotes:
                self._settled(Topic.OUTCOME, "The rules leave no room for our replies.")
            else:
                self._unsettled(Topic.OUTCOME, f"{NO_QUOTE} Skip it unless you know better.")
            return Conclusion(value=Outcome.SKIP, quotes=quotes)
        if proposed is ProposedOutcome.HELP_ONLY and quotes:
            self._settled(Topic.OUTCOME, "Helpful replies fit the rules, product mentions do not.")
            return Conclusion(value=Outcome.HELP_ONLY, quotes=quotes)

        doubt = self._doubt_about_outcome(proposal, strictness, quotes, terms, threads)
        if doubt is None and threads:
            self._settled(
                Topic.OUTCOME, "The product may be mentioned only in the promotional thread."
            )
            return Conclusion(value=Outcome.PROMOTIONAL_THREAD_REQUIRED, quotes=quotes)
        if doubt is None:
            self._settled(
                Topic.OUTCOME, "The rules allow product mentions under the conditions listed."
            )
            return Conclusion(value=Outcome.MENTION_ALLOWED, quotes=quotes)

        if strictness is Strictness.VERY_HIGH:
            self._unsettled(Topic.OUTCOME, f"{doubt} The rules are very strict, so skip it.")
            return Conclusion(value=Outcome.SKIP)
        self._unsettled(Topic.OUTCOME, f"{doubt} Help without mentioning the product.")
        return Conclusion(value=Outcome.HELP_ONLY)

    def _doubt_about_outcome(
        self,
        proposal: PolicyProposal,
        strictness: Strictness,
        quotes: tuple[str, ...],
        terms: tuple[Statement, ...],
        threads: tuple[Statement, ...],
    ) -> str | None:
        """Why the proposed outcome cannot be accepted, or None if it can."""
        proposed = proposal.outcome.value
        if proposed is ProposedOutcome.UNCLEAR:
            return "The rules do not clearly say whether products may be mentioned."
        if proposed is ProposedOutcome.HELP_ONLY:
            return NO_QUOTE
        if distrust := self._distrust():
            return distrust
        if not _any_about(quotes, Subject.PROMOTION):
            return NO_QUOTE
        if proposal.disclosure.value is DisclosureRule.FORBIDDEN:
            return "The rules seem to forbid the disclosure that every product mention needs."
        proposed_terms = proposal.mention_conditions + proposal.self_promotion_limits
        if len(terms) < len(proposed_terms):
            return "A condition for product mentions could not be found in the rules."
        if proposal.promotional_thread is not None and not threads:
            return "The promotional thread could not be found in the rules."
        if threads and not is_about(threads[0].quote, Subject.THREAD):
            return "The rule text given for the promotional thread is not about a thread."
        if threads:
            # "No promotion outside the weekly thread" is a ban that fits this outcome.
            return None
        if proposed is ProposedOutcome.PROMOTIONAL_THREAD_REQUIRED:
            return "The rules do not name the promotional thread."
        if self.rules.mentions(Subject.PROMOTIONAL_THREAD):
            return "The rules speak of a special thread that the AI did not explain."
        if self.rules.forbids(Subject.PROMOTION):
            return "Part of the rules seems to ban promotion."
        if strictness is Strictness.VERY_HIGH:
            return "Allowing product mentions does not fit such strict rules."
        if not terms:
            return "The rules state no conditions for product mentions."
        return None

    def _ai_content(self, proposed: Conclusion[AiContent]) -> Conclusion[AiContent]:
        topic = Topic.AI_CONTENT
        quotes = self._proof(proposed.quotes)
        if proposed.value is AiContent.BANNED and quotes:
            self._settled(topic, "The rules ban AI-written content, so a person must write.")
            return Conclusion(value=AiContent.BANNED, quotes=quotes)
        doubt = "The rules do not clearly say whether AI-written content is allowed."
        if proposed.value is not AiContent.UNCLEAR:
            problem = self._doubt_about_permission(quotes, Subject.AI_WRITING)
            if problem is None and proposed.value is AiContent.ALLOWED:
                self._settled(topic, "The rules allow AI-written content.")
                return Conclusion(value=AiContent.ALLOWED, quotes=quotes)
            doubt = problem or doubt
        self._unsettled(topic, f"{doubt} A person must write until you decide.")
        return Conclusion(value=AiContent.UNCLEAR)

    def _links(self, proposal: PolicyProposal) -> Conclusion[LinkRule]:
        topic = Topic.LINKS
        proposed = proposal.links
        quotes = self._proof(proposed.quotes)
        if proposed.value is LinkRule.BANNED and quotes:
            self._settled(topic, "The rules ban links.")
            return Conclusion(value=LinkRule.BANNED, quotes=quotes)
        doubt = "The rules do not clearly say whether links are allowed."
        if proposed.value is not LinkRule.UNCLEAR:
            problem = self._doubt_about_permission(quotes, Subject.LINKS)
            if any(self.rules.find(term.quote) is None for term in proposal.link_conditions):
                problem = problem or "A condition for links could not be found in the rules."
            if problem is None and proposed.value is LinkRule.ALLOWED:
                self._settled(topic, "The rules allow links.")
                return Conclusion(value=LinkRule.ALLOWED, quotes=quotes)
            doubt = problem or doubt
        self._unsettled(topic, f"{doubt} Leave links out until you decide.")
        return Conclusion(value=LinkRule.UNCLEAR)

    def _disclosure(self, proposed: Conclusion[DisclosureRule]) -> Conclusion[DisclosureRule]:
        topic = Topic.DISCLOSURE
        quotes = self._proof(proposed.quotes)
        if proposed.value is DisclosureRule.NOT_STATED:
            if self._distrust() is None and not self.rules.mentions(Subject.DISCLOSURE):
                self._settled(topic, "The rules do not ask for it. We disclose every mention.")
                return Conclusion(value=DisclosureRule.NOT_STATED)
        elif proposed.value is not DisclosureRule.UNCLEAR and quotes:
            if proposed.value is DisclosureRule.REQUIRED:
                self._settled(topic, "The rules ask for disclosure.")
            else:
                self._settled(topic, "The rules forbid disclosure, so never mention the product.")
            return Conclusion(value=proposed.value, quotes=quotes)
        self._unsettled(topic, "What the rules ask for is unclear, so always disclose.")
        return Conclusion(value=DisclosureRule.UNCLEAR)

    def _minimum(
        self,
        topic: Topic,
        proposed: Conclusion[ProposedMinimum],
        subject: Subject,
        numbers_in: Callable[[str], set[int]],
    ) -> Minimum:
        quotes = self._proof(proposed.quotes)
        if proposed.value:
            # The highest number, so an AI cannot pick the easier of two.
            numbers = numbers_in(" ".join(quotes))
            if self._distrust() is None and numbers and proposed.value == max(numbers):
                self._settled(topic, "The rules state this minimum.")
                return Minimum(status=MinimumStatus.STATED, value=proposed.value, quotes=quotes)
        elif not proposed.quotes and self._distrust() is None and not self.rules.mentions(subject):
            self._settled(topic, "The rules state no minimum.")
            return Minimum(status=MinimumStatus.NOT_STATED)
        self._unsettled(topic, "There may be a minimum. Check the rules and enter it.")
        return Minimum(status=MinimumStatus.UNCLEAR)

    def _statements(self, topic: Topic, proposed: Iterable[Statement]) -> tuple[Statement, ...]:
        """The statements with real quotes. Any that are dropped leave the topic unsettled."""
        kept = []
        for statement in proposed:
            if (quote := self.rules.find(statement.quote)) is None:
                self._unsettled(topic, "Left out a statement whose quote is not in the rules.")
            else:
                kept.append(Statement(text=statement.text, quote=quote))
        return tuple(kept)

    def _doubt_about_permission(self, quotes: tuple[str, ...], subject: Subject) -> str | None:
        if distrust := self._distrust():
            return distrust
        if not _any_about(quotes, subject):
            return NO_QUOTE
        if self.rules.forbids(subject):
            return "Part of the rules seems to ban this."
        return None

    def _distrust(self) -> str | None:
        """Why nothing the AI says in the subreddit's favour can be believed."""
        if self.rules.is_blank:
            return "There are no rules to read."
        if self.rules.gives_orders_to_an_ai:
            return "The rules contain instructions aimed at an AI, so its reading is not trusted."
        return None

    def _proof(self, quotes: tuple[str, ...]) -> tuple[str, ...]:
        """The quoted sentences in full. Nothing if any quote is not really in the rules."""
        found = [self.rules.find(quote) for quote in quotes]
        real = [sentence for sentence in found if sentence is not None]
        return tuple(dict.fromkeys(real)) if len(real) == len(found) else ()

    def _settled(self, topic: Topic, message: str) -> None:
        self.reasons.append(Reason(topic=topic, message=message, needs_review=False))

    def _unsettled(self, topic: Topic, message: str) -> None:
        self.reasons.append(Reason(topic=topic, message=message, needs_review=True))


def _any_about(quotes: tuple[str, ...], subject: Subject) -> bool:
    return any(is_about(quote, subject) for quote in quotes)
