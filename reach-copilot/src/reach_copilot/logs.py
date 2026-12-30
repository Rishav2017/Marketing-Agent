"""One log format for our code, libraries and the web server.

Use `structlog.get_logger()` and log an event name with fields:
`log.info("scan_finished", threads=12)`.
"""

import logging
import sys
from typing import TextIO

import structlog
from structlog.typing import EventDict, ExcInfo, Processor, WrappedLogger

from reach_copilot.redaction import format_error, redact
from reach_copilot.settings import Settings

HANDLER_NAME = "reach-copilot"


class StdoutHandler(logging.StreamHandler[TextIO]):
    """Looks up stdout each time, because test runners replace it."""

    def emit(self, record: logging.LogRecord) -> None:
        self.stream = sys.stdout
        super().emit(record)


def render_error(exc_info: ExcInfo) -> str:
    # Libraries may ask for a traceback when there is no error.
    return format_error(exc_info[1]) if exc_info[1] else "No error details"


def redact_event(_logger: WrappedLogger, _method: str, event: EventDict) -> EventDict:
    safe: EventDict = redact(event)
    return safe


def configure_logging(settings: Settings) -> None:
    """Safe to call again: it replaces only the handler it added before."""
    every_line: list[Processor] = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_logger_name,
        structlog.stdlib.add_log_level,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
    ]
    structlog.configure(
        processors=[
            structlog.stdlib.filter_by_level,
            *every_line,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        wrapper_class=structlog.stdlib.BoundLogger,
        logger_factory=structlog.stdlib.LoggerFactory(),
    )

    renderer: Processor
    if settings.environment == "production":
        renderer = structlog.processors.JSONRenderer()
    else:
        renderer = structlog.dev.ConsoleRenderer(
            colors=sys.stdout.isatty(), exception_formatter=structlog.dev.plain_traceback
        )
    handler = StdoutHandler()
    handler.set_name(HANDLER_NAME)
    handler.setFormatter(
        structlog.stdlib.ProcessorFormatter(
            foreign_pre_chain=every_line,
            processors=[
                structlog.stdlib.ProcessorFormatter.remove_processors_meta,
                structlog.processors.ExceptionRenderer(render_error),
                redact_event,
                renderer,
            ],
        )
    )
    root = logging.getLogger()
    for old in [existing for existing in root.handlers if existing.get_name() == HANDLER_NAME]:
        root.removeHandler(old)
    root.addHandler(handler)
    root.setLevel(logging.INFO)

    for name in ("uvicorn", "uvicorn.error"):
        logging.getLogger(name).handlers.clear()
        logging.getLogger(name).propagate = True
    # Our request line replaces this one, which would show query strings.
    logging.getLogger("uvicorn.access").handlers.clear()
    logging.getLogger("uvicorn.access").propagate = False
    # These log every address they call, and some addresses contain API keys.
    for name in ("httpx", "httpx2", "httpcore", "httpcore2"):
        logging.getLogger(name).setLevel(logging.WARNING)
