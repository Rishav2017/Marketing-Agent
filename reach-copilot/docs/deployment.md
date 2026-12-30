# Deployment

This guide puts Reach Copilot on one Linux server, step by step. Everything it needs is in
`deploy/`. Do the steps in order; each ends with a check. "Other setups" is for hosts that run
containers or databases for you.

What runs, and who can reach whom:

    internet -> proxy (Caddy, TLS) -> frontend (Next.js) -> web (FastAPI) -> db, redis
                                                worker, scheduler -> db, redis, internet

Only the proxy listens to the internet.

## 1. Prepare
You need:

- A server with Ubuntu 24.04 or Debian 13, 2 processors, 8 GB of memory and 40 GB of disk, whose
  address is public. 4 GB of memory works for a trial. Encrypt its disk if the host offers it.
- A domain name, such as `app.example.com`, with an **A record** that points to the server. Add
  no AAAA (IPv6) record; "Client addresses" says why.
- Ports 80 and 443 open to everyone, and SSH only to yourself, in the host's firewall. Docker
  goes around `ufw`, so use the host's own firewall.
- Docker with Compose 2.30 or later: <https://docs.docker.com/engine/install/ubuntu/>.
- The keys from "Email" and "Search and AI" below. You can add them later; until then sign-up or
  those features are refused, and nothing is faked.

Check: `docker compose version` prints 2.30 or more, and `dig +short app.example.com` prints the
server's address.

## 2. Get the code and write the settings

    git clone YOUR-REPOSITORY /opt/marketing-agent
    cd /opt/marketing-agent/reach-copilot/deploy
    cp env.example .env
    cp app.env.example app.env
    chmod 600 .env app.env

Fill in both files; they explain each value. `.env` is about this server: version, domain and
database passwords. `app.env` holds the app's own settings and keys. Make each password and the
session secret with its own `openssl rand -hex 32`. Keep a copy of both files in a password
manager: they are not in the backups, and git ignores them.

Leave `REACH_VERSION` empty for now; the next step gives you the value.

## 3. Build the images

    /opt/marketing-agent/reach-copilot/deploy/build.sh

It builds the images on this server and ends by printing the version to put in `.env`. The frontend
needs about 1.5 GB of free memory for this.

Check: `docker images` lists `reach-copilot` and `reach-copilot-frontend` with that version, and
`docker compose config --quiet`, run in `deploy/`, prints nothing.

## 4. Start

    docker compose up --detach --wait db redis
    docker compose run --rm migrate
    docker compose up --detach --wait

The first line also creates the database and its users. The second creates the tables; the web
server never does that by itself.

Check:

- `docker compose ps` shows `db`, `redis`, `web`, `frontend` and `proxy` as healthy, and `worker`
  and `scheduler` as running. If not, `docker compose logs web` says why.
- `https://app.example.com` opens with a valid certificate. The first one can take a minute;
  `docker compose logs proxy` shows problems, usually DNS or a closed port 80.
- The app can send email. Then sign up once, which also tests the worker:

      docker compose run --rm web python -m reach_copilot.send_test_email you@example.com

- `docker compose logs scheduler` shows `scheduled_job_sent` every five minutes, and
  `docker compose logs worker` shows no `job_failed`.

After a restart of the server, everything starts by itself. Try it once with `sudo reboot`.

## 5. Back up every day

    sudo install -d -m 700 /var/backups/reach-copilot
    sudo /opt/marketing-agent/reach-copilot/deploy/backup.sh

It saves the whole database in one file, reads the file back to check it, and removes old ones.
Then let it run each night with `sudo crontab -e`:

    MAILTO=you@example.com
    30 2 * * * /opt/marketing-agent/reach-copilot/deploy/backup.sh > /dev/null

Cron sends errors to that address only if the server can send mail. If it cannot, end the line
with `&& curl -fsS ADDRESS`, where the address comes from a service that warns you when the daily
call does not arrive.

**Copy the backups to another place**, or they are lost with the server. Use a tool that encrypts
them, such as restic, and a store that nobody else can read. Delete copies there on the same
schedule as below.

Check: a new file each morning in `/var/backups/reach-copilot`.

### How long backups are kept
14 days (`BACKUP_KEEP_DAYS`). If new backups fail, the last ones stay longer, but never more than
30 days. So the promise to customers, for the privacy policy, is: **deleted data is gone from
backups within 30 days**. It holds only if the copies elsewhere, disk snapshots by the host, and
the database that a restore leaves behind go within 30 days too.

Redis is not backed up. It holds queued jobs, the month's search budget and rate limits. Without
it, waiting jobs are lost and the budget starts again from zero.

## 6. Restore

    sudo /opt/marketing-agent/reach-copilot/deploy/restore.sh /var/backups/reach-copilot/reach-DATE.dump

The backup is loaded and checked next to the running database: complete, right owner, and
row-level security on every organization's table. If anything is wrong, it stops there and
nothing has changed. Only then does the app stop for a few seconds, and the databases swap names.
Everyone must sign in again.

Afterwards:

1. Open the app and look around. To undo the restore, swap the names back:

       docker compose stop web worker scheduler
       docker compose exec db psql --username postgres \
           --command "ALTER DATABASE reach RENAME TO reach_unwanted" \
           --command "ALTER DATABASE reach_replaced_DATE RENAME TO reach"
       docker compose start web worker scheduler

2. **Repeat deletions.** A backup brings back what was deleted after it was made. The script lists
   organizations that came back. Each deletion logs `organization_deleted` with the organization's ID
   and the time. Delete those IDs again:

       docker compose run --rm web python -m reach_copilot.organization_data.delete_again ID [ID ...]

   That log line is the only record of a deletion, and Docker keeps the logs on this server only. So
   send the logs to a place outside the server and keep them there for at least 30 days, as long as
   backups may exist.
3. Drop the replaced database with the command the script prints, within 30 days.
4. If the backup is from an older version, run `docker compose run --rm migrate`.

**On a new server**, do steps 1 to 4 with the saved `.env` and `app.env`, then copy the backup there
and restore it. Backups do not contain database users or passwords. `create-database.sh` makes them
when the new server first starts.

Practise this every few months on a spare server. A backup that was never restored is a hope.

## 7. Upgrade
Migrations change the tables first, then the new version starts. Read the release's notes, then:

    cd /opt/marketing-agent/reach-copilot/deploy
    sudo ./backup.sh
    docker compose run --rm migrate alembic current    # write this down, for going back
    git pull
    ./build.sh                                         # put the version it prints in .env
    docker compose stop web worker scheduler
    docker compose run --rm migrate
    docker compose up --detach --wait

The app is away for as long as the migration takes. Building comes first, so that is short.

Check: as in step 4. Then remove images you no longer need with `docker image rm`, but keep the
previous version.

New versions of Postgres 17, Redis, Caddy and the base images bring security fixes. Each month:
`docker compose pull db redis proxy`, `BUILD_OPTIONS=--pull ./build.sh`,
`docker compose up --detach --wait`. A new major version of
Postgres is different: it cannot read the old files. Back up, start with an empty volume, restore.

## 8. Roll back
If the new version changed no tables (`alembic current` prints the same as before the upgrade):
go back with

    git checkout OLD-VERSION                           # and put it in .env as REACH_VERSION
    docker compose up --detach --wait

If it did, undo the tables first, **while `.env` still names the new version**, because the old one
does not know the new migrations:

    docker compose stop web worker scheduler
    docker compose run --rm migrate alembic downgrade REVISION-YOU-WROTE-DOWN

Then go back as above. `git checkout main` returns to the newest code later. Undoing a migration
deletes what was stored in the tables it had added. If it fails, restore the backup instead,
which loses everything since then.

## Client addresses
Rate limits need the client's real address. In this setup:

1. Caddy throws away any `X-Forwarded-For` the client sent and writes the address it saw.
2. Next.js passes the header on unchanged.
3. The backend believes the header only from `REACH_TRUSTED_PROXIES`. `compose.yaml` sets it to
   `10.214.1.0/24`, a network that holds only Next.js and the backend.

Keep to these rules if you change anything:

- Clients must not reach Next.js or the backend except through the proxy. Next.js does not add the
  address it saw, so a client that reaches it directly can claim any address.
- `REACH_TRUSTED_PROXIES` lists Next.js and every further proxy between it and the client, but not
  the one that clients connect to. Never list a network that clients can connect from. If it is
  empty, the header is ignored, and behind Next.js everyone shares one limit.
- With a CDN or load balancer in front of Caddy, Caddy sees only that. Set `trusted_proxies` in the
  Caddyfile to its published addresses, and let only those reach ports 80 and 443.
- IPv6 stays off, because Docker hands IPv6 clients over with its own address, and all of them would
  share one limit.
- Start uvicorn with `--no-proxy-headers`, as the image does.

## Workers and private networks
Workers read websites that customers name. A hostile one could try to lead them to the server's
own network or to a cloud's metadata address, which can hand out keys. Two layers stop this:

- `website/addresses.py` refuses every address that is not public.
- The worker's container starts with `block-private-networks`. It sets firewall rules inside the
  container, gives up the right to change them, and only then starts the worker. Allowed are
  public addresses, and Postgres and Redis on their ports. If the rules cannot be set, the worker
  does not start.

The worker uses public name servers (1.1.1.1 and 9.9.9.9), because a server's own is often at a
private address. `DNS_SERVER_1` and `DNS_SERVER_2` in `.env` change them. If your email service or
another service has a private address, add it to `ALLOWED_PRIVATE_SERVICES` in `compose.yaml`.

Knowledge sources are read in separate processes, each with at most 768 MB and 90 seconds, two
at once. Websites for a profile suggestion are read in the worker itself. The worker's container may use 2 GB in all. Above that, Linux ends the
process and Docker starts it again; Redis hands its unfinished jobs over after a minute or two.

## Security headers
Every answer has headers against being framed, against guessing file types, and against telling
other sites where a person came from. Caddy adds HSTS: browsers will use only https for a year.

Pages also have a Content-Security-Policy, made in `frontend/src/proxy.ts`. It never allows
`unsafe-inline` or `unsafe-eval` scripts:

- Our own scripts in the page head are allowed by their hash, computed from the same text that
  the page shows.
- Next.js writes inline scripts of its own, with the page's data in them. They differ per request,
  so no list of hashes can cover them. They get a random nonce per page instead.
- A nonce only works on pages made at the moment they are asked for. So `app/layout.tsx` reads a
  request header, which turns off prepared static pages. The pages hold no data and are quick to
  make. In return, a CDN must not cache them.
- `style="..."` attributes are allowed. They cannot run code.

A new outside service in the browser, such as analytics or a font, needs an entry in that policy.

## Search and AI
To search Google, also set `REACH_SEARCH_PROVIDER=serper` and `REACH_SERPER_API_KEY`. Without them
the app starts, but searches are refused. Optional limits are in `.env.example`.

Without Google, set `REACH_SEARCH_PROVIDER=none`. There are then no ranking scans, and fresh scans
use the research tools that each organization connects under Integrations. Changing
`REACH_SESSION_SECRET` makes their saved keys unreadable, so they must be connected again.

To search for everyone with one account, set `REACH_RESEARCH_ORGANIZATION_ID` to the ID of one of
your own organizations; it is in the address of its pages. Whoever manages its integrations signs
in to the tools once. All other organizations then search through them, see only whether the
search is available, and cannot connect their own. Every organization keeps its own monthly
limit, but the account's own limits are shared by all. If the sign-in ends, fresh scans stop for
everyone until someone signs in again, so also add a second tool. Check that the tool's terms
allow use for your customers.

The app starts without real AI services, but refuses to use the fake ones in production:

| Setting | Value |
|---|---|
| `REACH_LLM_PROVIDER` | `anthropic`, `openai`, `gemini` or `openrouter`, with `REACH_LLM_API_KEY` |
| `REACH_EMBEDDING_PROVIDER` | `voyage`, with `REACH_VOYAGE_API_KEY` |

Every provider but `anthropic` also needs `REACH_LLM_MODEL`. `custom` is any other service with an API
like OpenAI's chat completions, at `REACH_LLM_BASE_URL`. The chosen service receives thread texts and
customers' facts, so check its terms and name it in your privacy policy. Add its prices to
`prices.toml`, or its cost is listed as unknown.

With `anthropic`, Claude Opus 5.6 writes, scores and checks; Claude Haiku 5.5 classifies.
`REACH_LLM_MODEL` sets one model for everything and `REACH_LLM_MODELS` sets single purposes. Any model must support structured
outputs. Claude Opus 5.6 requires that Anthropic keeps requests for 30 days, so an account with
zero data retention must choose another model, such as `claude-opus-5-5`.

AI visibility checks run only for the engines you switch on, for example
`REACH_AI_ENGINES={"chatgpt": "real", "perplexity": "real"}`, with `REACH_OPENAI_API_KEY`,
`REACH_PERPLEXITY_API_KEY` or `REACH_GEMINI_API_KEY`. An engine without its key is left out. For
Gemini use a project with billing, or Google may use the questions to improve its products.
Gemini answers without Google Search, whose terms forbid this use; `docs/architecture.md` has the
details. `REACH_AI_ANSWER_DAYS` says after how many days an engine's answer texts are deleted.

To try the keys, run `uv run python scripts/check_real_providers.py` with them set. It sends one or
two small requests to each service that has a key, and the services charge for them.

## Email
Without these settings the app runs, but sign-up, password reset and invitations answer 503.
Set them together, for the web server and the workers. Any email service that offers SMTP works.

| Setting | Value |
|---|---|
| `REACH_SMTP_HOST` | The service's SMTP server |
| `REACH_SMTP_PORT` | `587` if left out. `465` and `2465` use TLS from the start, others STARTTLS |
| `REACH_SMTP_USERNAME`, `REACH_SMTP_PASSWORD` | The login the service gives you for SMTP |
| `REACH_EMAIL_FROM` | The sender's address, on a domain you confirmed with the service |
| `REACH_EMAIL_FROM_NAME` | `Reach Copilot` if left out |

The connection is always encrypted and the server's certificate checked. Only a mail server on
`localhost` may go without.

Mail services trust a message only if the domain's owner vouches for it. The email service shows
the exact DNS records to add where the domain is managed:

- **SPF** lists the servers that may send email for the domain. Keep one SPF record per name;
  if there is one already, add the new service to it.
- **DKIM** publishes a key. The service signs each message, and the receiver checks with that
  key that it really comes from the domain and was not changed.
- **DMARC** says what to do with messages that fail both checks. Start with a TXT record named
  `_dmarc` holding `v=DMARC1; p=none; rua=mailto:you@your-domain`, which only sends you reports.
  When they show that all your real email passes, change `none` to `quarantine`, later `reject`.

Turn off click and open tracking in the service: tracking rewrites the private links. Then send
one test email. It says what went wrong if it fails:

    docker compose run --rm web python -m reach_copilot.send_test_email you@example.com

In the received message, look for `spf=pass`, `dkim=pass` and `dmarc=pass` in the original
headers ("Show original" in Gmail). Then sign up once in the app, which also tests the worker.

Messages wait in Redis, encrypted, until a worker sends them. After a temporary failure the
worker tries again for about eight minutes. A message that is refused, or older than an hour, is
dropped; `email_not_sent` in the log and in Sentry gives the reason, without the address.
Changing `REACH_SESSION_SECRET` makes waiting messages unreadable, so they are dropped too.

## Watching it
- `/health` says the backend runs. `/ready` also checks Postgres and Redis. Compose uses `/ready`.
  From outside, let a monitoring service open `https://app.example.com/sign-in`.
- Logs are JSON lines: `docker compose logs --since 1h web`. Docker keeps 50 MB per container. They
  hold no email addresses or message texts.
- Search them for `job_failed`, `email_not_sent` and `redis_unavailable`. `REACH_SENTRY_DSN` sends
  unexpected errors, from the web server and the workers, to Sentry.
- Every request is one line with its route, `status` and `duration_ms`. `jq` reads the lines. This
  shows the slowest requests of the past day. Those ending in `/events` stay open on purpose:

      docker compose logs --no-log-prefix --since 24h web \
        | jq -rR 'fromjson? | select(.event == "request" and .duration_ms > 1000)
            | [.duration_ms, .status, .method, .route] | @tsv' | sort -rn | head -20

- `rate_limited` is written for each request refused by a limit, with the limit's name. Many for
  `sign-in` limits can be an attack; many for others can mean a limit is too low. This counts them:

      docker compose logs --no-log-prefix --since 24h web \
        | jq -rR 'fromjson? | select(.event == "rate_limited") | .limit' | sort | uniq -c

- This shows what the AI cost for each organization, the most expensive first. It prints IDs and
  numbers only. The costs are estimates from `prices.toml`; work without a known price is counted
  under "unknown cost". Google searches are counted, not priced. Deleted organizations are gone:

      docker compose run --rm web python -m reach_copilot.usage.costs --days 30

- Watch the disk: `df -h` and `docker system df`.

## Other setups
On a platform that runs containers, use the same two images:

| Service | Command |
|---|---|
| Migration, before each release | `alembic upgrade head` |
| Web server, port 8000 | the image's own |
| Worker | `block-private-networks dramatiq --skip-logging reach_copilot.jobs.worker:setup --processes 1 --threads 4` |
| Scheduler, one is enough | `python -m reach_copilot.jobs.scheduler` |
| Frontend, port 3000 | the image's own, with `REACH_BACKEND_URL` set when it starts |

The backend refuses to start in production without `REACH_DATABASE_URL`, `REACH_REDIS_URL` (a server
that never evicts data, `noeviction`), `REACH_WEB_URL`, `REACH_TRUSTED_PROXIES` and
`REACH_SESSION_SECRET`, which must be the same for every container. The built-in health check is for
the web server; turn it off for the others.

`block-private-networks` needs to start as root with the capabilities named in the file. Where a
platform does not allow that, start the worker without it and block the networks listed in the
file with the platform's own outgoing firewall rules.

A managed Postgres must be version 16 or later with pgvector. The migrations create the roles
`reach_app` and `reach_system`, and the app switches to them. The user that migrates needs
`CREATEROLE` and the right to create extensions, not superuser. Without `CREATEROLE`, an
administrator first runs:

    CREATE ROLE reach_app;
    CREATE ROLE reach_system;
    GRANT reach_app, reach_system TO migrating_user;

Give the web server and workers their own login, so they never hold the owner's password:

    CREATE ROLE reach_web LOGIN NOINHERIT PASSWORD '...';
    GRANT reach_app, reach_system TO reach_web;

The app asks for its role with the `options` connection parameter. Some connection poolers refuse
it; then use the direct address. Do not set a pooler to ignore it. Managed backups must also go
within 30 days, or the promise to customers must change.

## Checks
- `scripts/check.sh` runs every backend check.
- `scripts/check_deployment.sh` builds both images and tries out everything in `deploy/`: start,
  client addresses with a forged header, the worker's firewall, backup, restore onto the same and
  onto an empty server, and undoing a migration. It uses its own containers and removes them.
- Nothing runs these by itself in this repository yet.
