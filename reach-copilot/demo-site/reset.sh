#!/usr/bin/env bash
# Puts the online demo back to fresh sample data, dated from today: reset.sh <folder of build.sh>
# Needs the local database container and a Vercel login.
set -euo pipefail
cd "$(dirname "$0")/.."
api=$(cd "$1/api" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
db() { docker exec -i -e ONLINE="${ONLINE:-}" reach-copilot-db-1 "$@"; }

(cd "$api" && npx --yes vercel@latest env pull "$work/env" --environment=production </dev/null >/dev/null 2>&1)
ONLINE=$(sed -n 's/^DATABASE_URL_UNPOOLED="\(.*\)"$/\1/p' "$work/env")
[ -n "$ONLINE" ] || { echo "The online database's address was not found." >&2; exit 1; }

db psql -U reach -d postgres -qc "drop database if exists reach_demo_site" -c "create database reach_demo_site"
export REACH_DATABASE_URL=postgresql+psycopg://reach:reach@localhost:5432/reach_demo_site
uv run --no-sync alembic upgrade head >/dev/null 2>&1
uv run --no-sync python -m reach_copilot.demo >/dev/null 2>&1
db pg_dump -U reach -d reach_demo_site --data-only --exclude-table=alembic_version >"$work/demo.sql"

# The new data is prepared beside the old, which is then swapped out within about a second. If
# anything fails before that, the demo stays as it was.
name=${ONLINE##*/}
name=${name%%\?*}
at() { printf %s "${ONLINE/\/$name\?//$1?}"; }
run() { TARGET=$1 && shift && docker exec -i -e TARGET="$TARGET" reach-copilot-db-1 sh -c 'psql "$TARGET" -q -v ON_ERROR_STOP=1 "$@"' - "$@"; }

# Only ever replaces a database that holds the demo and nothing else.
run "$ONLINE" <<'SQL'
do $$ begin
  if to_regclass('public.organizations') is not null then
    -- ORGANIZATION_ID in demo/base.py
    if exists (select from public.organizations
        where id <> '810d8d75-2f8b-552f-875d-8950d1b0ae0c') then
      raise exception 'This database holds more than the demo.';
    end if;
  end if;
end $$;
SQL
run "$(at postgres)" -c "drop database if exists demo_next" -c "create database demo_next"
next=$(at demo_next)
REACH_DATABASE_URL=${next/#postgres*:\/\//postgresql+psycopg://} uv run --no-sync alembic upgrade head >/dev/null 2>&1
run "$next" --single-transaction -f - <"$work/demo.sql" >/dev/null
run "$(at postgres)" --single-transaction >/dev/null <<SQL
select pg_terminate_backend(pid) from pg_stat_activity
  where datname in ('$name', 'demo_next') and usename = current_user;
alter database "$name" rename to demo_old;
alter database demo_next rename to "$name";
SQL
run "$(at postgres)" -c "drop database demo_old with (force)"
echo "The online demo is fresh again."
