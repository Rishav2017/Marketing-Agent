"""The largest request body the API accepts."""

from starlette.datastructures import Headers
from starlette.middleware.body_limit import RequestBodyLimitMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from reach_copilot.errors import request_too_large_response

# A route that needs more, such as a file upload, sets its own:
# @router.post("/files", max_body_size=20_000_000)
MAX_BODY_BYTES = 1_000_000


class BodyLimitMiddleware:
    """Starlette's limit, but its plain text refusal becomes our usual error."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = RequestBodyLimitMiddleware(app, max_body_size=MAX_BODY_BYTES)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        replacing = False

        async def send_error_as_json(message: Message) -> None:
            nonlocal replacing
            if message["type"] == "http.response.start" and message["status"] == 413:
                content_type = Headers(raw=message["headers"]).get("content-type", "")
                replacing = content_type.startswith("text/plain")
                if replacing:
                    await request_too_large_response()(scope, receive, send)
            if not replacing:
                await send(message)

        await self.app(scope, receive, send_error_as_json)
