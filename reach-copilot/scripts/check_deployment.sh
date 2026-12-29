#!/usr/bin/env bash
# Tries out deploy/ with the real images: start, client addresses, the worker's firewall,
# backup, restore, and moving to an older version and back. Uses its own containers and ports,
# and removes them again. Needs about 1 GB of free memory for Docker.
#   COMPOSE        "docker-compose" where "docker compose" does not exist
#   BUILD_OPTIONS  for docker build, see deploy/build.sh
#   SKIP_BUILD=1   use the images of the last run
set -euo pipefail
cd "$(dirname "$0")/.."

project=reach-deployment-check
version=deployment-check
http_port=${CHECK_HTTP_PORT:-8080}
https_port=${CHECK_HTTPS_PORT:-8443}

step() { printf '\n== %s\n' "$*"; }
fail() {
  echo "FAILED: $*" >&2
  exit 1
}

if [ -z "${SKIP_BUILD:-}" ]; then
  step "Build the images"
  REACH_VERSION=$version deploy/build.sh
fi

# A copy, so that a real .env in deploy/ is never touched. Inside the repository, because
# Docker on a Mac may only see the home folder.
work=$(mktemp -d "$PWD/.check-deployment.XXXXXX")
cp deploy/* "$work"
export COMPOSE="${COMPOSE:-docker compose} --project-name $project"
export BACKUP_DIR="$work/backups"
compose() { (cd "$work" && $COMPOSE "$@"); }
clean_up() {
  result=$?
  if [ "$result" -ne 0 ]; then compose logs --tail 40 || true; fi
  docker rm --force "$project-website" "$project-client-one" "$project-client-two" >/dev/null 2>&1 || true
  compose --profile tools down --volumes --timeout 5 >/dev/null 2>&1 || true
  docker network rm "$project-public" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$result"
}
trap clean_up EXIT

cat >"$work/.env" <<ENV
REACH_VERSION=$version
REACH_HOST=localhost
REACH_PORT_IN_URL=:$https_port
REACH_HTTP_PORT=$http_port
REACH_HTTPS_PORT=$https_port
DB_ADMIN_PASSWORD=$(openssl rand -hex 32)
DB_OWNER_PASSWORD=$(openssl rand -hex 32)
DB_APP_PASSWORD=$(openssl rand -hex 32)
ENV
cat >"$work/app.env" <<ENV
REACH_SESSION_SECRET=$(openssl rand -hex 32)
REACH_EMAIL_FROM_NAME=Costs \$HOME
ENV

start_everything() {
  compose up --detach --wait db redis
  compose run --rm migrate
  compose up --detach --wait
}
sql() { compose exec -T db psql --username postgres --dbname reach --quiet --no-align --tuples-only \
  --set ON_ERROR_STOP=1 --command "$1"; }
get() { curl --silent --show-error --insecure --max-time 20 "https://localhost:$https_port$1" "${@:2}"; }

step "Start"
start_everything
[ "$(compose exec -T web printenv REACH_EMAIL_FROM_NAME)" = "Costs \$HOME" ] ||
  fail "a value with a dollar sign was changed"

step "Pages, headers and the API through the proxy"
headers=$(get /sign-in --dump-header - --output /dev/null)
for header in "HTTP/2 200" "content-security-policy: default-src" "strict-transport-security:" \
  "x-content-type-options: nosniff"; do
  grep --quiet --ignore-case "^$header" <<<"$headers" || fail "no '$header' in: $headers"
done
answer=$(get /api/v1/auth/me --dump-header -)
grep --quiet '"request_id"' <<<"$answer" || fail "the backend did not answer: $answer"
if grep --quiet "web:8000" <<<"$answer"; then fail "the answer names an internal address"; fi

step "Client addresses: a forged X-Forwarded-For changes nothing"
# Two clients in front of the proxy. Both keep running, or Docker would give the second one the
# address of the first.
for client in one two; do
  docker run --detach --name "$project-client-$client" --network "${project}_edge" \
    --no-healthcheck "reach-copilot:$version" sleep 600 >/dev/null
done
sign_in() { # client, attempts
  docker exec --interactive "$project-client-$1" python - "$2" "https://localhost:$https_port" <<'PYTHON'
import http.client, json, socket, ssl, sys

class Proxy(http.client.HTTPSConnection):
    def connect(self):
        self.sock = self._context.wrap_socket(
            socket.create_connection(("proxy", 443), 20), server_hostname="localhost"
        )

context = ssl._create_unverified_context()  # this check uses a certificate made on the spot
for number in range(int(sys.argv[1])):
    client = Proxy("localhost", context=context)
    client.request(
        "POST",
        "/api/v1/auth/sign-in",
        json.dumps({"email": "someone@example.com", "password": "wrong password"}),
        {
            "Content-Type": "application/json",
            "Origin": sys.argv[2],
            "X-Forwarded-For": f"198.51.100.{number}",
        },
    )
    print(client.getresponse().status, end=" ")
PYTHON
}
first=$(sign_in one 12) second=$(sign_in two 1)
echo "first client: $first / second client: $second"
[[ $first == *" 429 429 " ]] || fail "forged addresses got around the limit"
[[ $first != 429* && $second != 429* ]] || fail "both clients share one limit"

step "The worker reaches the internet, Postgres and Redis, but nothing else that is private"
# A network with a public address range plays the internet, so nothing real is contacted.
docker network create --subnet 44.31.7.0/24 "$project-public" >/dev/null
docker run --detach --name "$project-website" --network "$project-public" --ip 44.31.7.10 \
  --no-healthcheck "reach-copilot:$version" python -m http.server 80 >/dev/null
docker network connect "$project-public" "$(compose ps --quiet worker)"
address() { docker inspect --format "{{(index .NetworkSettings.Networks \"${project}_$2\").IPAddress}}" \
  "$(compose ps --quiet "$1")"; }
gateway=$(docker network inspect --format '{{(index .IPAM.Config 0).Gateway}}' "${project}_outside")
sleep 2
compose exec -T worker python - "$(address web data)" "$(address web outside)" "$gateway" <<'PYTHON'
import socket, sys

def reaches(host, port):
    try:
        socket.create_connection((host, port), 3).close()
    except OSError:
        return False
    return True

web, web_outside, host = sys.argv[1:]
allowed = [("44.31.7.10", 80), ("db", 5432), ("redis", 6379)]
blocked = [(web, 8000), (web_outside, 8000), (host, 22), (host, 80), (host, 53)]
blocked += [("169.254.169.254", 80), ("169.254.170.2", 80), ("192.168.5.2", 22), ("10.0.0.1", 80)]
wrong = [f"{it} is blocked" for it in allowed if not reaches(*it)]
wrong += [f"{it} is reachable" for it in blocked if reaches(*it)]
sys.exit("FAILED: " + ", ".join(wrong) if wrong else 0)
PYTHON
# The same address is reachable without the firewall, so the test above proves something.
compose exec -T scheduler python -c \
  "import socket, sys; socket.create_connection((sys.argv[1], 8000), 3)" "$(address web data)"
compose exec -T worker python - <<'PYTHON'
import subprocess, sys

status = dict(line.split(":", 1) for line in open("/proc/1/status"))
if set(status["Uid"].split()) != {"10001"} or int(status["CapBnd"], 16) or int(status["CapEff"], 16):
    sys.exit("FAILED: the worker still has special rights")
PYTHON
if compose exec -T --user 10001 worker nft flush ruleset 2>/dev/null; then
  fail "the worker's user can switch the firewall off"
fi

step "Backup and restore"
kept=11111111-1111-4111-8111-111111111111 deleted=22222222-2222-4222-8222-222222222222
sql "INSERT INTO organizations (id, name) VALUES ('$kept', 'Kept'), ('$deleted', 'Deleted later')"
sql "SELECT md5(string_agg(polrelid::regclass || polname || polroles::regrole[]::text, ',' ORDER BY polrelid::regclass::text, polname)) FROM pg_policy" >"$work/policies"
touch -t 202001010000 "$work/old" && mkdir -p "$BACKUP_DIR" && mv "$work/old" "$BACKUP_DIR/reach-old.dump"
"$work/backup.sh"
[ ! -e "$BACKUP_DIR/reach-old.dump" ] || fail "an old backup was not removed"
backup=$(ls "$BACKUP_DIR"/reach-*.dump)
[ "$(wc -l <<<"$backup")" -eq 1 ] || fail "expected one backup"

check_restored() {
  compose up --detach --wait
  [ "$(sql "SELECT count(*) FROM organizations")" = 2 ] || fail "organizations are missing"
  [ "$(sql "SELECT md5(string_agg(polrelid::regclass || polname || polroles::regrole[]::text, ',' ORDER BY polrelid::regclass::text, polname)) FROM pg_policy")" = "$(cat "$work/policies")" ] ||
    fail "the policies changed"
  # As the app itself: its own login, its own code.
  compose exec -T web python - "$kept" <<'PYTHON'
import sys, uuid
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from reach_copilot.all_models import Base  # noqa: F401
from reach_copilot.db import build_engine
from reach_copilot.models import Organization
from reach_copilot.settings import Settings
from reach_copilot.tenancy import organization_session

engine = build_engine(Settings())
count = text("SELECT count(*) FROM organizations")
with engine.connect() as connection:
    user = connection.scalar(text("SELECT session_user || ' ' || current_user"))
    assert user == "reach_web reach_app", user
    assert connection.scalar(count) == 0
with organization_session(engine, uuid.UUID(sys.argv[1])) as session:
    assert session.scalar(count) == 1
    assert session.scalars(select(Organization)).one().name == "Kept"
PYTHON
  get /api/v1/auth/me | grep --quiet '"request_id"' || fail "the app does not answer"
}

sql "DELETE FROM organizations WHERE id = '$deleted'"
output=$("$work/restore.sh" "$backup")
echo "$output"
[ "$(tail -1 <<<"$output")" = "$deleted" ] || fail "the deleted organization was not pointed out"
check_restored

if head -c 2000 "$backup" >"$work/cut.dump" && "$work/restore.sh" "$work/cut.dump" 2>/dev/null; then
  fail "a damaged backup was accepted"
fi
check_restored

step "Restore on a new, empty server"
compose --profile tools down --volumes
start_everything
"$work/restore.sh" "$backup"
check_restored

step "Back to the tables of an older version, and forward again"
compose run --rm migrate alembic downgrade -1
compose run --rm migrate
compose up --detach --wait
docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | grep "$project"

step "Everything works"
