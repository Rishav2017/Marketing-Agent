"""Rules for the disclosure statement that goes into replies mentioning the product.

They are plain word checks for English text. They catch a statement that is empty, vague or a
denial, not every misleading one: approving a reply still means reading it.
"""

import re

from reach_copilot.profile.text import one_line

MIN_LENGTH = 10
MAX_LENGTH = 200

FIRST_PERSON = {"i", "im", "my", "we", "our"}
WORKS_THERE = (
    r"(?:work(?:ing)? (?:at|for|on)|employed|employee|(?:co ?)?found(?:er|ed)|owner|ceo|cto"
    r"|(?:my|our) (?:company|employer|team|startup|product)|we (?:make|build))"
)
# "I'm not an employee of" is a denial. "I'm not neutral, I work at" is not, so "I" ends it.
DENIAL = re.compile(
    r"\b(?:not|never|don t|dont|didn t|no longer|used to|former|formerly|previously|ex)"
    rf"(?: (?!i\b|im\b)\w+){{0,3}} {WORKS_THERE}\b"
)
# People leave these out when they name their company.
LEGAL_ENDINGS = {"inc", "llc", "ltd", "limited", "pvt", "private", "gmbh", "corp", "plc"}


def words(text: str) -> list[str]:
    return re.findall(r"\w+", text.casefold())


def check_disclosure(text: str, employer: str) -> str:
    """Return the tidied statement, or raise ValueError with a message for the person."""
    text = one_line(MAX_LENGTH)(text)
    if len(text) < MIN_LENGTH:
        raise ValueError(f"Use at least {MIN_LENGTH} characters.")
    if "://" in text or "www." in text.casefold():
        raise ValueError("Leave out links.")
    spoken = " ".join(words(text))
    name = words(employer)
    while len(name) > 1 and name[-1] in LEGAL_ENDINGS:
        name.pop()
    if not name:
        raise ValueError("Add your company's name to the product profile first.")
    if f" {' '.join(name)} " not in f" {spoken} ":
        raise ValueError(f"Name your employer, {employer}, in the statement.")
    if FIRST_PERSON.isdisjoint(spoken.split()):
        raise ValueError('Write it about yourself, for example starting with "I work at".')
    if DENIAL.search(spoken):
        raise ValueError("Say that you work there now. This reads as if you do not.")
    if not re.search(rf"\b{WORKS_THERE}\b", spoken):
        raise ValueError('Say how you are connected, for example "I work at" and the name.')
    return text
