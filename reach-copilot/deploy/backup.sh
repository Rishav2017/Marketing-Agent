#!/usr/bin/env bash
# Saves one backup of the database and removes old ones. Run it every day; see the guide.
#   BACKUP_DIR        where backups go, /var/backups/reach-copilot if not set
#   BACKUP_KEEP_DAYS  days to keep them, 14 if not set
# Ends with an error if anything went wrong, so that cron or a monitor can tell someone.
set -euo pipefail
cd "$(dirname "$0")"
umask 077 # backups hold customers' data

compose=${COMPOSE:-docker compose}
folder=${BACKUP_DIR:-/var/backups/reach-copilot}
keep_days=${BACKUP_KEEP_DAYS:-14}
# We promise customers that deleted data is gone from backups after 30 days. This holds even
# when new backups fail, so a failing backup must be repaired well before then.
longest_days=30
if ! [[ $keep_days =~ ^[0-9]+$ ]] || ((keep_days < 1 || keep_days > longest_days - 1)); then
  echo "BACKUP_KEEP_DAYS must be from 1 to $((longest_days - 1))." >&2
  exit 1
fi

remove_older_than() {
  # find counts whole days: +N means at least N+1 days old.
  find "$folder" -maxdepth 1 -name 'reach-*.dump*' -mtime +$(($1 - 1)) -print -delete
}

mkdir -p "$folder"
remove_older_than "$longest_days"

file="$folder/reach-$(date -u +%Y-%m-%dT%H%M%SZ).dump"
trap 'rm -f "$file.partial"' EXIT
# As the superuser, because row-level security would hide rows from every other user.
$compose exec -T db pg_dump --username postgres --format custom reach >"$file.partial"
# Reads the whole file, so a cut-off or damaged one is noticed now.
$compose exec -T db pg_restore --file /dev/null <"$file.partial"
mv "$file.partial" "$file"

remove_older_than "$keep_days"
echo "Saved $file ($(du -h "$file" | cut -f1))"
