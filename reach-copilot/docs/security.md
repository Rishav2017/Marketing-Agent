# Security

What protects what, what was checked, and what is still open. Last reviewed on 2026-12-29, by reading
the code and testing on a development machine. This was not a penetration test. It covers what
was merged by that day, so not the browser helper (task 9.1) or a real email service (task 10.8).
Changes merged later need their own look.

## What protects what

| Danger | Protection | Where |
|---|---|---|
| One organization reaching another's data | The organization is in the address and membership is read on every request. Queries are filtered, then Postgres checks again with row-level security. Foreign keys between organizations' tables include the organization | `organizations/access.py`, `tenancy.py`, `row_security.py` |
| Password hashes reaching an organization's session | It may read only the ID, email and active state of users | migration `0035`, `Person` in `models.py` |
| Someone doing more than their role allows | Every endpoint names a permission | `organizations/permissions.py` |
| Stolen or guessed sign-ins | Session tokens are random, stored only as a hash, and end after 7 days, on sign-out and on a password reset. The cookie is `HttpOnly`, `Secure` in production and `SameSite=Lax`. Attempts are limited | `auth/` |
| Leaked links | Reset, confirmation and invitation links carry their token after `#`, which browsers do not send, and stop working once used. Invitations work only for the invited address | `auth/users.py`, `team/invitations.py` |
| Other sites acting for a visitor | Changes are accepted only from our own address | `csrf.py` |
| Harmful text shown in a page | React escapes it, no page inserts stored text as HTML, and the content policy allows no foreign scripts. Links from outside must be http or https | `frontend/src/proxy.ts`, `visibility/citations.py`, `platforms/` |
| Our servers led to private addresses | Every address is checked after the name is looked up, also after each redirect, and exactly that address is connected to. The worker's firewall blocks private networks too | `website/addresses.py`, `website/fetch.py`, `deploy/block-private-networks` |
| Research tools that people connect | Only https and public addresses, as above, without redirects. Only a search that does not say it changes anything is called. Keys and sign-ins are encrypted, never shown again and not exported. A sign-in works once, for the person who started it. A whole thread is fetched only for automatic drafts, and names are removed before it is saved | `research/` |
| Hostile files and pages | Limits on size, pages, tags and unpacked size. Knowledge sources are read in a process without secrets, with limits on time and memory | `knowledge/isolation.py`, `website/content.py` |
| Instructions hidden in websites, files, threads or AI answers | Prompts mark them as data, and answers must fit a schema. Code checks quotes, policy and approval. The AI has no tools and cannot approve or post | `replies/verification.py`, `replies/workflow.py`, `policies/recommend.py` |
| Formulas in exported tables | Cells that could start one are made plain text | `csv_cells.py` |
| Personal data in imported results | Only known columns are read, as dates, numbers, known words and known replies. No text of a cell is saved | `results/` |
| Running up our costs | Monthly plan limits, hourly limits for each organization, and 5 new organizations a day for each person | `usage/limits.py`, `rate_limits.py` |
| Secrets in logs and error reports | Values are removed by name and by pattern. Sentry gets no messages or request bodies | `redaction.py`, `monitoring.py` |

## What was checked, and how

- **Endpoints:** tests fail if an endpoint under an organization has no permission check, or if a new
  endpoint appears outside one without being added to a short list.
- **Tables:** tests fail if an organization's table has no row-level security, or a foreign key to
  another such table that leaves out the organization.
- **Slow text patterns:** all 111 patterns were timed on 20,000 characters of hostile text. The ones
  that grew too fast are used only on short text or from a fixed place. The checks that run
  during a request were also timed at their longest allowed input: under a second each.
- **Secrets:** a search of the original repository's git history for common key formats, private keys and settings files, and
  of a production build of the frontend, found none.
- **Known vulnerabilities:** `uv audit` and `npm audit` (`frontend`, `subreddit-app`) found none on
  the review date.
- **By reading, with their existing tests:** the other rows above, background jobs, export and
  deletion, replies, results and their import, analytics, the overview, style examples, the
  subreddit app, Docker and `deploy/`. `scripts/check_deployment.sh` was not run again.

Fixed in this review: one person could create organizations without end, each with its own plan
allowance; a page made only of tags could use up the worker's memory; and a session limited to one
organization could read every password hash.

## Accepted risks

- Row-level security guards against our own mistakes, not against SQL injection: injected SQL could
  change the role. An organization's session can also read the email address of every user.
- One person with both roles can approve and publish their own reply.
- Pages for a profile suggestion are read inside the worker, not in a separate process.
- On Linux, code that broke out of the file parser would run as the same user as the worker.
- One session secret protects several things. Changing it also drops waiting emails.
- Verifying edited replies and making embeddings have hourly limits but no monthly plan limit.
- The name of an organization appears in invitation emails, so it can carry unwanted text.
- Redis has no password. Only our own containers can reach its network.
- Base images follow version tags, not fixed digests.

## What a person must still do

- Order a penetration test by an outside company before launch.
- Check a real server: certificate, host firewall, SSH, disk encryption and copies of backups.
- Run both audits regularly and update images each month, as in `docs/deployment.md`.
- Turn on two-factor sign-in for the host, domain, email, AI and code accounts. Reach Copilot itself
  has none for its users.
- Decide who receives security reports and who acts on a leaked key.
