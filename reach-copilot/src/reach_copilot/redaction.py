"""Keeps secrets and personal data out of logs. A safety net: do not log them at all."""

import re
import traceback
from typing import Any

import psycopg
from fastapi.exceptions import ValidationException
from pydantic import ValidationError
from sqlalchemy.exc import StatementError

REDACTED = "[redacted]"

# Compared with each word of a key, so "access_token" is hidden and "input_tokens" is not.
SECRET_WORDS = {
    "authorization",
    "body",
    "cookie",
    "cookies",
    "dsn",
    "email",
    "passwd",
    "password",
    "secret",
    "token",
}
SECRET_PHRASES = ("api_key", "database_url", "query_string")

# Lengths are limited so that a huge value cannot make these slow.
TEXT_RULES = [
    # Values that Pydantic repeats in its messages.
    (re.compile(r"input_value=.*?(?=, input_type=|$)", re.S), f"input_value={REDACTED}"),
    # Logins and query strings inside addresses.
    (re.compile(r"://[^/\s@]{1,500}@"), f"://{REDACTED}@"),
    (re.compile(r"(https?://[^\s?#]{1,2000})[?#][^\s\"']*"), rf"\1?{REDACTED}"),
    (re.compile(r"\b(bearer|basic)\s+[\w.~+/=-]{8,}", re.I), rf"\1 {REDACTED}"),
    (
        re.compile(
            r"(password|passwd|secret|token|api[_-]?key|authorization|cookie)"
            r"(['\"]?\s{0,5}[:=]\s{0,5})(\"[^\"]*\"|'[^']*'|[^\s,;&]+)",
            re.I,
        ),
        rf"\1\2{REDACTED}",
    ),
    (re.compile(r"[\w.+%-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+"), REDACTED),
]


def redact_text(text: str) -> str:
    for pattern, replacement in TEXT_RULES:
        text = pattern.sub(replacement, text)
    return text


def is_secret_key(key: str) -> bool:
    name = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", key).lower().replace("-", "_")
    return not SECRET_WORDS.isdisjoint(name.split("_")) or any(
        phrase in name for phrase in SECRET_PHRASES
    )


def redact(value: Any) -> Any:
    """A copy that is safe to log."""
    if value is None or isinstance(value, bool | int | float):
        return value
    if isinstance(value, dict):
        return {
            redact_text(str(key)): REDACTED if is_secret_key(str(key)) else redact(item)
            for key, item in value.items()
        }
    if isinstance(value, list | tuple | set | frozenset):
        return [redact(item) for item in value]
    if isinstance(value, BaseException):
        return f"{type(value).__name__}: {safe_message(value)}"
    return redact_text(str(value))


def safe_message(error: BaseException) -> str:
    """An error's message without the data that database and validation errors repeat."""
    if isinstance(error, StatementError) and error.orig is not None:
        return f"{type(error.orig).__name__}: {safe_message(error.orig)}"
    if isinstance(error, psycopg.Error) and error.sqlstate:
        constraint = error.diag.constraint_name
        return f"SQLSTATE {error.sqlstate}" + (f", constraint {constraint}" if constraint else "")
    if isinstance(error, ValidationError | ValidationException):
        return "; ".join(
            f"{'.'.join(map(str, item['loc']))}: {item['type']}" for item in error.errors()
        )
    return redact_text(str(error))


def format_error(error: BaseException, seen: frozenset[int] = frozenset()) -> str:
    """A traceback with its causes. Local variables are never included."""
    seen |= {id(error)}
    parts = []
    earlier = error.__cause__ or (None if error.__suppress_context__ else error.__context__)
    if earlier is not None and id(earlier) not in seen:
        link = "caused" if error.__cause__ else "was being handled before"
        parts.append(f"{format_error(earlier, seen)}\n\nThe error above {link} this one:\n\n")
    parts.append("Traceback (most recent call last):\n")
    parts.extend(traceback.format_tb(error.__traceback__))
    parts.append(f"{type(error).__module__}.{type(error).__qualname__}: {safe_message(error)}")
    if isinstance(error, BaseExceptionGroup):
        for inner in error.exceptions:
            if id(inner) not in seen:
                parts.append(f"\n\nIncluded error:\n\n{format_error(inner, seen)}")
    return "".join(parts)
