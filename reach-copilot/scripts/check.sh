#!/usr/bin/env bash
# Runs every backend check at once and fails if any fails.
# Postgres and Redis must be running. TEST_DATABASE_URL and TEST_REDIS_URL work as for pytest.
set -euo pipefail
cd "$(dirname "$0")/.."

uv sync --locked --quiet
export UV_NO_SYNC=1

logs=$(mktemp -d)
trap 'rm -rf "$logs"' EXIT
names=()
pids=()

start() {
  local name=$1
  shift
  "$@" >"$logs/$name" 2>&1 &
  names+=("$name")
  pids+=("$!")
}

start lint uv run ruff check .
start format uv run ruff format --check .
start types uv run mypy
start tests uv run pytest -q -n 4
start migrations uv run python scripts/check_migrations.py

failed=0
for i in "${!pids[@]}"; do
  if wait "${pids[$i]}"; then result=passed; else result=FAILED failed=1; fi
  echo "== ${names[$i]}: $result"
  cat "$logs/${names[$i]}"
done
exit "$failed"
