# One image for the web server, migrations and workers; the command decides which.
FROM ghcr.io/astral-sh/uv:0.14.0 AS uv

FROM python:3.12-slim-trixie AS build
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_NO_CACHE=1 UV_PYTHON_DOWNLOADS=never
WORKDIR /app
# Dependencies first, so code changes do not reinstall them.
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
COPY README.md ./
COPY src ./src
RUN uv sync --locked --no-dev --no-editable

FROM python:3.12-slim-trixie
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    REACH_ENVIRONMENT=production
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin reach
# Lets workers shut themselves off from private networks.
RUN apt-get update && apt-get install --yes --no-install-recommends nftables \
    && rm -rf /var/lib/apt/lists/*
COPY deploy/block-private-networks /usr/local/bin/
WORKDIR /app
COPY --from=build /app/.venv ./.venv
COPY alembic.ini ./
COPY migrations ./migrations
USER 10001
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)"]
# The app reads X-Forwarded-For itself, from REACH_TRUSTED_PROXIES only.
CMD ["uvicorn", "reach_copilot.main:app", "--host", "0.0.0.0", "--port", "8000", \
    "--no-proxy-headers", "--timeout-graceful-shutdown", "5"]
