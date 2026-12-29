#!/usr/bin/env bash
# Replaces the database with a backup: deploy/restore.sh /var/backups/reach-copilot/FILE.dump
# The backup is loaded and checked beside the current database first. The app stops only for
# the moment of the swap, and the replaced database stays until you drop it.
set -euo pipefail
file=$(realpath "${1:?Usage: restore.sh FILE.dump}")
cd "$(dirname "$0")"
compose=${COMPOSE:-docker compose}

sql() { # database, then what to run, from standard input
  $compose exec -T db psql --username postgres --dbname "$1" \
    --set ON_ERROR_STOP=1 --quiet --no-align --tuples-only
}

echo "Loading the backup into a new database..."
sql postgres <<'SQL'
DROP DATABASE IF EXISTS reach_restoring WITH (FORCE);
CREATE DATABASE reach_restoring OWNER reach_owner;
REVOKE ALL ON DATABASE reach_restoring FROM PUBLIC;
GRANT CONNECT ON DATABASE reach_restoring TO reach_web;
SQL
$compose exec -T db pg_restore --username postgres --dbname reach_restoring \
  --single-transaction --exit-on-error <"$file"

echo "Checking that organizations are still kept apart..."
sql reach_restoring <<'SQL'
DO $$
DECLARE wrong text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO wrong
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    AND (c.relname = 'organizations' OR EXISTS (
      SELECT FROM pg_attribute a
      WHERE a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped))
    AND NOT (c.relrowsecurity AND c.relforcerowsecurity
      AND EXISTS (SELECT FROM pg_policy p
        WHERE p.polrelid = c.oid AND 'reach_app'::regrole = ANY (p.polroles)));
  IF wrong IS NOT NULL THEN RAISE EXCEPTION 'No row-level security on: %', wrong; END IF;

  SELECT string_agg(tablename, ', ') INTO wrong
  FROM pg_tables WHERE schemaname = 'public' AND tableowner <> 'reach_owner';
  IF wrong IS NOT NULL THEN RAISE EXCEPTION 'Not owned by reach_owner: %', wrong; END IF;

  IF NOT EXISTS (SELECT FROM alembic_version) THEN RAISE EXCEPTION 'No migrations'; END IF;
  SET LOCAL ROLE reach_app;
  IF EXISTS (SELECT FROM organizations) THEN
    RAISE EXCEPTION 'reach_app can see organizations without naming one';
  END IF;
END $$;
-- Sign-ins from the past must not come back to life. Everyone signs in again.
DELETE FROM session_tokens;
SQL

list="SELECT id FROM organizations ORDER BY id::text COLLATE \"C\""
before=$(sql reach <<<"$list" 2>/dev/null || true)
after=$(sql reach_restoring <<<"$list")
returning=$(LC_ALL=C comm -13 <(echo "$before") <(echo "$after"))

echo "Switching over..."
trap '$compose start web worker scheduler' EXIT # also if the swap fails
$compose stop web worker scheduler
replaced="reach_replaced_$(date -u +%Y%m%d%H%M%S)"
sql postgres <<SQL
SELECT count(*) FROM (
  SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('reach', 'reach_restoring')
) AS ended \g /dev/null
BEGIN;
ALTER DATABASE reach RENAME TO $replaced;
ALTER DATABASE reach_restoring RENAME TO reach;
COMMIT;
SQL

echo "Done. The database that was replaced is now called $replaced."
echo "Drop it when you no longer need it, at most 30 days from now. It holds customers' data:"
echo "  $compose exec db dropdb --username postgres $replaced"
if [ -n "$returning" ]; then
  echo
  echo "These organizations are in the backup but were not in the replaced database. If their"
  echo "owners deleted them after the backup was made, delete them again (see the guide):"
  echo "$returning"
fi
