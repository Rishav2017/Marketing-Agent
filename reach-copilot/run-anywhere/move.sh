#!/usr/bin/env bash
# Runs inside a container: compose.yaml calls it for "save" and "load".
set -euo pipefail
umask 077
file=/moving/reach.dump

if [ "$1" = save ]; then
  pg_dump --format custom --dbname reach --file "$file.unfinished"
  pg_restore --list "$file.unfinished" >/dev/null
  mv "$file.unfinished" "$file"
  chown "$(stat -c %u:%g /moving)" "$file"
  echo "Saved everything to moving/reach.dump. It holds private data."
  exit
fi

[ -f "$file" ] || { echo "Put the saved file at moving/reach.dump first." >&2; exit 1; }
in_use=$(psql -d postgres -Atc "SELECT count(*) FROM pg_stat_activity WHERE datname = 'reach'")
[ "$in_use" = 0 ] || { echo "Stop the app first: docker compose down" >&2; exit 1; }

# Loaded beside the present data, which stays under another name.
psql -d postgres -qv ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS reach_loading" -c "CREATE DATABASE reach_loading"
# Saved files do not hold these roles, which row-level security is written for.
psql -d postgres -qv ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF to_regrole('reach_app') IS NULL THEN CREATE ROLE reach_app; END IF;
  IF to_regrole('reach_system') IS NULL THEN CREATE ROLE reach_system; END IF;
END $$;
SQL
pg_restore --no-owner --dbname reach_loading --single-transaction --exit-on-error "$file"
old=reach_before_$(date -u +%Y%m%d%H%M%S)
psql -d postgres -qv ON_ERROR_STOP=1 --single-transaction \
  -c "ALTER DATABASE reach RENAME TO $old" -c "ALTER DATABASE reach_loading RENAME TO reach"
echo "Loaded. Start the app: docker compose up -d"
