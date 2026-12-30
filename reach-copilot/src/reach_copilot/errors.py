"""The one format for every API failure.

Raise `ApiError(409, "already_member", "This person is already a member.")`.
"""

import re
from collections.abc import Mapping, Sequence
from http.client import responses
from typing import Any

import structlog
from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException

log = structlog.get_logger(__name__)


class FieldError(BaseModel):
    field: str
    message: str


class ErrorDetails(BaseModel):
    code: str
    message: str
    request_id: str | None
    # Sent only when submitted values are invalid.
    fields: list[FieldError] | None = None


class ErrorResponse(BaseModel):
    error: ErrorDetails


class ApiError(Exception):
    """A failure the caller should see. Never put secrets or submitted values in the message."""

    def __init__(
        self, status: int, code: str, message: str, headers: Mapping[str, str] | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.headers = headers


def error_response(
    status: int,
    code: str,
    message: str,
    headers: Mapping[str, str] | None = None,
    fields: list[FieldError] | None = None,
) -> JSONResponse:
    request_id = structlog.contextvars.get_contextvars().get("request_id")
    details = ErrorDetails(code=code, message=message, request_id=request_id, fields=fields)
    body = ErrorResponse(error=details).model_dump(
        exclude={"error": {"fields"}} if fields is None else None
    )
    return JSONResponse(body, status_code=status, headers=headers)


def internal_error_response() -> JSONResponse:
    return error_response(500, "internal_error", "Something went wrong. Please try again.")


def request_too_large_response() -> JSONResponse:
    return error_response(413, "request_too_large", "This request is too large.")


def add_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ApiError, handle_api_error)
    app.add_exception_handler(HTTPException, handle_http_error)
    app.add_exception_handler(RequestValidationError, handle_validation_error)


async def handle_api_error(_request: Request, error: Exception) -> Response:
    assert isinstance(error, ApiError)
    log_server_error(error, error.status)
    return error_response(error.status, error.code, error.message, error.headers)


async def handle_http_error(_request: Request, error: Exception) -> Response:
    """Errors raised by FastAPI and its libraries."""
    assert isinstance(error, HTTPException)
    status = error.status_code
    if status in (204, 304):  # These may not have a body.
        return Response(status_code=status, headers=error.headers)
    if status == 413:
        return request_too_large_response()
    log_server_error(error, status)

    message = responses.get(status, "Request failed")
    code = re.sub(r"\W+", "_", message.lower())
    detail: Any = error.detail
    # fastapi-users sends a code such as LOGIN_BAD_CREDENTIALS, sometimes with a reason.
    if isinstance(detail, dict) and "code" in detail:
        code = str(detail["code"]).lower()
        message = str(detail.get("reason", message))
    elif isinstance(detail, str) and re.fullmatch(r"[A-Z]+(_[A-Z]+)+", detail):
        code = str(detail).lower()
    elif isinstance(detail, str):
        message = detail
    return error_response(status, code, message, error.headers)


async def handle_validation_error(_request: Request, error: Exception) -> Response:
    assert isinstance(error, RequestValidationError)
    fields = [
        FieldError(field=field_name(item), message=field_message(item)) for item in error.errors()
    ]
    return error_response(
        422, "validation_error", "Some of the submitted values are not valid.", fields=fields
    )


def field_name(item: Mapping[str, Any]) -> str:
    """The path without its source: ("body", "keywords", 0) becomes "keywords.0"."""
    location: Sequence[str | int] = item["loc"]
    if item["type"] == "json_invalid" or len(location) == 1:
        return str(location[0])
    return ".".join(str(part) for part in location[1:])


def field_message(item: Mapping[str, Any]) -> str:
    """Pydantic's message, unless it would repeat what was submitted."""
    message = str(item["msg"])
    if item["type"] in ("value_error", "assertion_error"):
        message = message.removeprefix("Value error, ").removeprefix("Assertion failed, ")
        submitted = item.get("input")
        repeats_input = isinstance(submitted, str) and submitted != "" and submitted in message
    else:
        repeats_input = item["type"] in ("union_tag_invalid", "uuid_parsing")
    return "This value is not valid." if repeats_input else message


def log_server_error(error: Exception, status: int) -> None:
    """Record why a request was refused with a 5xx status."""
    if status >= 500:
        log.warning("request_refused", status=status, exc_info=error)
