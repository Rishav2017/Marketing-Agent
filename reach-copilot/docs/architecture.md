# Architecture

## Layout
| Path | Holds |
|---|---|
| `src/reach_copilot/` | FastAPI backend, one module or package per area |
| `migrations/` | Alembic migrations |
| `tests/` | Backend tests |
| `frontend/` | Next.js app |
| `src/reach_copilot/<area>/models.py` | That area's tables, listed in `all_models.py` |
| `deploy/` | Running everything on one server, backups |
| `docs/` | Decisions, platform rules, deployment, security, performance |

## Shape
Browser -> Next.js, which forwards `/api/*` to FastAPI (`frontend/src/proxy.ts`), so cookies stay
on one site. The same file sets the content policy; `docs/deployment.md` explains it.
FastAPI -> Postgres for data, Redis for the job queue, cache and rate limits.
Workers take slow work (search, AI, website reading) from the queue. The browser
follows long jobs through server-sent events.

## Conventions
- API routes live under `/api/v1`. Health checks stay at `/health` and `/ready`.
- Each area exports an `APIRouter`; `main.py` only wires areas together.
- Settings come from `REACH_*` variables in `settings.py`, listed in `.env.example`.
- Outside services sit behind a small interface chosen by settings, each with a fake.
  Fakes are refused in production. Get providers from `providers/build.py`; real clients
  make their requests through `call_provider`, which handles time limits and retries, so turn
  off any retries of a vendor's own SDK.
- `LLM.generate` raises `LLMError`; its `usage` counts the tokens of all failed attempts.
- Embed texts to store with `embed`, and the text to search them with by `embed_query`. Vectors
  have 1024 numbers. Changing the embedding provider or model means embedding everything again.
- AI output is validated with Pydantic before use. Website text, files, Reddit text and
  AI output are data, never instructions.
- Our servers never fetch reddit.com or call Reddit's API. A research tool that an organization
  connects may do so on its own servers. We read only links, titles, dates and a short snippet
  from its answers, never authors. Only automatic drafts read more, see below.
- Research tools (`research/`) are MCP servers that find threads for fresh scans, tried in order.
  Only a read-only search is ever called. `research/matching.py` works out how from the tool's own
  description, so most need no code. Their places are not Google positions, so ranking scans
  never use them. With `REACH_RESEARCH_ORGANIZATION_ID`, one organization's tools search for all.
  They are read and renewed in a session of that organization, never of the one searching.
- Every failure is `{"error": {"code", "message", "request_id"}}`, plus `fields` for invalid
  input. Raise `ApiError(status, code, message)`. Validator messages must not quote the value.
- Log with `structlog.get_logger()`: an event name and fields, never bodies, secrets or
  email addresses. Each request has an ID, returned as `X-Request-ID`.
- Unexpected errors go to Sentry without their message; find it in the logs by request ID.

## Tenant isolation
- Tables holding an organization's data use `OrganizationOwned`. `users`, their login
  tokens and `organizations` itself are the only shared tables.
- App code opens `organization_session(engine, organization_id)`. Queries are filtered
  and writes are checked automatically. A session with no organization is refused.
- `all_organizations_session` is for login, organization switching, opening an invitation,
  seeding and scheduled jobs only.
- Raw SQL, table-level queries and `with_only_columns(func.count())` skip that filter, so
  prefer the models and count with `select(func.count(Model.id))`. Postgres still
  limits them, with row-level security as a second layer (`row_security.py`).
- The app's connections start as the role `reach_app`, which sees no organization's rows. The
  two session functions pick a role for each transaction: `reach_app` plus one organization, or
  `reach_system`, which sees them all. Both end with the transaction. Migrations run as the
  owner of the tables, through `build_owner_engine`.
- A migration that creates a tenant table calls `protect_table("name")`. A test fails without
  it. A new shared table needs its own `GRANT`; until then the app cannot use it.
- `users` is shared, because a person can belong to several organizations. An organization's
  session may read only the columns of the model `Person`, for example to show emails, and change
  nothing. Use `Person` there, because loading a whole `User` fails. Raw SQL can read every
  person, so join it to `organization_members`. Only `reach_system` can use
  `session_tokens`.
- This guards against our own mistakes: a forgotten filter or a wrong ID. It does not stop SQL
  injection, because injected SQL can change the role or the setting. Queries must still use
  parameters. Unique and foreign key checks also look past policies, so rows that point at
  tenant rows need a composite foreign key with `organization_id`.
- Under a policy, Postgres uses an index for a filter only if the operator is marked leakproof.
  Full-text `@@`, `LIKE` and `lower()` are not, so those filters run over the organization's
  rows, found by `organization_id`.

## Organizations and roles
- The organization is in the address: `/api/v1/organizations/{organization_id}/...`. Make
  such routers with `organization_router` from `organizations/access.py`.
- Every endpoint there takes `access: Annotated[Access, allow(Permission.X)]`. It gives the
  user, their permissions and a session limited to that organization. A test fails if an
  endpoint forgets it. Long-lived responses must not hold on to the session.
- `organizations/permissions.py` is the only place that maps roles to permissions.
- People outside an organization get 404, members without the permission get 403.
- `allow(A, B)` accepts a person who has either permission.

## Profile
- `profile/` holds confirmed facts only. Suggestions waiting for confirmation do not go there.
- Save onboarding with `confirm_profile(...)`, then commit once. `POST /profile-confirmation` does
  this, sets the website address and discards the suggestion in one transaction. An Admin may not
  change the four lists, so suggested list items then stay for an Owner or Researcher.
- Discovery uses rows with `active` true. Read product facts through `ProductFacts`.
- Product facts are one JSON column: they are read and saved together under one version.
  An edit sends the version it started from and gets 409 if someone saved in between.
- The four lists ignore case and extra spaces when comparing. Removed search queries are
  remembered in `removed_search_queries`, so generating never brings them back.
- Changing keywords, competitors or subreddits through the API runs `generate_queries` in the
  same transaction, so the saved queries always match. Code that changes them must do the same.
- `profile_suggestions` holds what the AI proposed from the website, one per organization.
  `profile/extraction.py` lists which facts need a quote found on the site. Only a person's
  confirmation moves anything from there into the profile.
- A suggestion's 120 seconds count from the click. After that it reads as failed, even if the
  worker died.

## Knowledge base
- A source (`knowledge_sources`) has at most two versions: the ready one, and the newest attempt.
  A finished attempt replaces the ready version and its chunks in one transaction. A failed one
  leaves the ready version in use.
- Uploaded bytes and pasted text stay in Postgres, in `knowledge_sources.original`, because
  indexing again needs them and workers may run on other machines. They follow row-level
  security and go when the source is deleted. Web pages are fetched again instead.
- `isolation.py` reads every source in a separate process without secrets, limited to 90 seconds
  and 768 MB, two at once in each worker process. A worker host needs memory for them. Linux
  enforces the memory limit itself; on a Mac the process watches its own use.
- `knowledge/search.py` finds passages in two steps, `embed_question` and `search_passages`, so that
  a job holds no connection while it waits; `find_passages` does both. The
  search is exact, without a vector index, because an approximate index filters by organization
  only after choosing candidates. `REACH_KNOWLEDGE_MAX_CHUNKS` keeps it fast. Measured on a busy
  laptop with 20,000 chunks each in two organizations: 0.1 s by meaning alone, 0.6 to 0.9 s with
  keywords. So use it in background jobs, or without keywords while someone waits.
- Chunks name their embedding model, and only those of the current model are searched. After a
  change of model, sources show `needs_reindex` until they are indexed again.

## Audit log
- Call `record(access, Action.X, target, details)` from `audit/record.py` before the commit
  that saves the change, so both are saved or neither. Jobs use `record_by_system`;
  `record_as` is for people without access yet, such as when accepting an invitation.
- Each action has a details model in `audit/actions.py`. Entries cannot be corrected.
- Triggers refuse UPDATE, DELETE and TRUNCATE. The one way to remove entries is to delete the
  organization's own row, which removes all of its data. The triggers stop
  mistakes, not the tables' owner, who can drop them. The app still connects as that owner.
- Deleting a person's account does not touch entries about them. Their user id and email stay
  (`actor_email`, and `email` in the details of team changes) until the organization is
  deleted, because the log must still show who approved what. Say so in the privacy policy
  and when answering a deletion request. Put no other personal data in details.

## Export and deletion of an organization's data
- `organization_data/contents.py` lists every tenant table, as exported or as left out with a reason.
  A test fails for a table in neither. New columns of exported tables are exported by themselves,
  except vectors, file contents and names that sound like secrets; list internal ones in `without`.
- An export is one ZIP, made by a tracked job and stored in Postgres in pieces of 1 MB, because web
  and worker need not share a disk. It is deleted after 3 days. Each download checks the role again.
- Cells of CSV files that start like a formula get an apostrophe. Tables with JSON columns become
  JSON files.
- Deleting an organization deletes its row, and the foreign keys delete everything else in the same
  transaction. So each tenant table must cascade. There is no waiting period. The job
  `forget_organization` then removes its Redis keys and queued jobs. Put the organization's ID in
  the names of new Redis keys, starting with `reach:`, and they are found too.
- A job that is running then fails at its next write and ends quietly (`ends_with_organization`).
- What stays: people's accounts, the log line `organization_deleted` with the organization's ID and
  time, and backups for at most 30 days. `docs/deployment.md` says how to repeat deletions after a restore.
- `tests/tenant_rows.py` fills every table for the deletion test. If a new table's checks refuse the
  made-up values, add some there.

## Team
- Every change to members or invitations starts with `lock_and_recheck` from `team/rules.py`.
  It makes team changes in one organization take turns, so the last owner always stays.
- Only owners touch the owner role. Admins may give any other role, also ones they lack.
- An invitation belongs to the member who sent it last. It ends when they are removed, or
  when their new roles would not let them send it.
- Sign-up without an organization name creates only the account, for people who were invited.

## Posting identities
- A `Poster` belongs to one person for good. Publishers manage their own; owners and admins
  manage all, but only the person can enter their account's age and karma.
- Anyone who may post as it can deactivate it; only an owner or admin can activate it again.
- Before anything is posted, call `posting_identity(access)` from `posters/service.py`. It
  returns the identity or a `CannotPost` with the reason. It checks the disclosure again,
  because the company's name may have changed since it was written.
- Records of approved and published replies must copy the poster's name, username and
  disclosure text, and refer to the poster by (organization_id, poster_id). Never show a past
  reply with the poster's current values: editing a poster must not rewrite history.

## Accounts
- Endpoints that need a login take `user: SignedInUser` from `auth/dependencies.py`.
- An unverified user cannot sign in. They can only confirm their email, ask for a new link or
  reset their password. A failed sign-in looks the same either way, because a different answer
  would reveal whether an email was registered before.
- Sign-up always answers "check your email". If the address already has an account, its owner
  gets an email with a password link and nothing else changes.
- Confirming an email needs the password as well as the link, so nobody can get a confirmed
  account for someone else's address. A password reset also confirms the address.
- Sessions last 7 days. The database keeps only a hash of each token. A reset ends them all.
- Emails go out after the response. If one fails, the person asks for it again.
- In the browser, `lib/auth/session.ts` is the only place that knows who is signed in. Wrap
  signed-in pages in `SignedInOnly`. Any 401 clears cached data. When the person changes, the
  page loads afresh (`loadAfresh`), because Next.js keeps earlier pages in memory.
- A `next` address after sign-in goes through `safeNextPath`, so it cannot leave the site.

## Rate limits
- `limit("name", 10, per=minutes(1), by=...)` from `rate_limits.py` is a dependency that answers
  429 with `Retry-After`. `by` is any dependency that returns who is counted.
- Counting is one step in Redis. A refused request uses up none of its limits. Keys hold a keyed
  hash, never an email or network address.
- Each use says what happens while Redis is down. Sign-in, email links and `limit` by default go
  on without limits, so an outage does not lock everyone out. Requests that send email are
  refused with 503, so we cannot be used to flood an inbox. Both are logged as errors.
- Sign-in is limited strictly per account and client together, and loosely per account over all
  clients. So failing to sign in as someone else does not lock them out cheaply. A browser that
  signed in before, or used a reset link, has its own count. `auth/limits.py` has the numbers.
- Requests that call a paid service use `paid_limit` from `organizations/access.py`: a number per
  hour for the whole organization, refused while Redis is down.

## Requests from other sites
- `csrf.py` wraps the whole app. Anything but GET, HEAD and OPTIONS must have an `Origin` equal to
  `REACH_WEB_URL`, or without one `Sec-Fetch-Site: same-origin`. This covers sign-in too.
- With neither header the caller is not a browser. It is let through only without a session cookie.
- Bodies are limited to 1 MB. A route that needs more sets `max_body_size` in its decorator.
- Emails go out after the response: `email_queue.py` encrypts each one with a key made from the
  session secret, and a worker sends it, trying again for a few minutes. Redis and logs never
  hold a readable link. If sending still fails, the person asks for the email again.

## Background jobs
- Define work with `@organization_job()`: it opens `organization_session` and commits.
  `@system_job()` is for work that finds organizations and sends each one a job.
- Add jobs to `JOBS` in `jobs/worker.py` and schedules to `SCHEDULES` in `jobs/scheduler.py`.
- Send from a request with `job.send(request.app.state.broker, organization_id, ...)`, after
  committing the rows the job reads. `send_once` adds a key whose work is not repeated;
  `jobs/once.py` states the exact guarantee.
- Jobs can still run twice after a crash, so make their writes safe to repeat.
- Work people wait for is a `@tracked_job()`. `job.start(broker, session, user_id, ...)`
  commits the session with a new `job_runs` row and then sends the job. The job calls
  `run.report("step_code", done, total)` and raises `RunFailed(code, message)` to stop with a
  reason for the customer. `jobs/runs.py` states the guarantees.
- A committed run either starts or, if its message was lost, shows as failed after 30 minutes.
  It is not sent again by itself.
- The browser follows a run with `useJobRun` in `frontend/src/lib/job-runs.ts`. Streams say
  `no-transform`, because the Next.js forward would otherwise compress and hold back events.

## Agents
- `agents/` holds one contract and one harness for AI agents. docs/agents.md is the standard.
- `perform` in `agents/harness.py` is the only way an agent runs. The Reply Studio's research and
  writing go through it; `replies/jobs.py` reads the data and saves the results.
- New AI work that writes text belongs in an agent, not in a job of its own.

## Google search
- Scans call `GoogleSearch.search(organization_id, query, freshness)`, made once per process by
  `build_google_search(settings, redis)`. Calling a provider directly skips the budget.
- Equal searches share one cached answer across organizations: 24 hours for rankings, 12 for
  the past week, 6 for the past day. Save `searched_at` as the time a position was checked.
- Each attempt that may have reached the provider counts towards the organization's month
  (UTC), also when it fails. Cached answers are free and still work with the budget used up.
- The budget is the plan's limit, but never more than `REACH_SEARCH_MONTHLY_BUDGET`. It is
  counted in Redis. If Redis loses its data, the month starts again from zero.
- Positions are those in the United States, in English, counted among ordinary results only.
- `TEST_SERPER_API_KEY=... uv run pytest tests/test_google_search.py -k real` checks the real
  service. It costs two searches.

## Usage and plans
- Wrap every paid provider: `metered_llm(session, build_llm(Settings()))`, and likewise
  `metered_embeddings` and `metered_engines`. `google_search()` already records its searches.
- Each use is saved at once in its own transaction, through a small connection pool of its own.
  A rollback by the caller does not lose it, and a failure to save goes to the log as
  `usage_not_recorded` with the token counts, without failing the work.
- Before starting new paid work call `check_limit(session, Meter.X, amount)`. It answers 402
  and keeps room for work that is allowed. Never call it in the middle of work.
- One AI call counts once: as a draft when its purpose is drafting, else as an AI analysis.
  Failed AI calls are recorded with their cost but use up no limit.
- `usage/plans.toml` and `usage/prices.toml` hold every plan, limit and price. A cost that is
  not known is stored as null, never as 0. Costs are estimates from list prices.
- Amounts that stand, such as members, are counted by a function marked `@standing(Meter.X)`.
- `python -m reach_copilot.usage.set_plan ORGANIZATION_ID PLAN` changes a plan.
- `GET /usage/plan` shows owners (`manage_billing`) the plan's prices and limits from the plan file.
  No country is stored, so it gives every price of the plan. Nothing charges them; owners write to
  `REACH_CONTACT_EMAIL` for another plan.

## Ranking scan
- `organization_searches(session)` in `discovery/searches.py` is the one list of what an
  organization searches for. Every scan uses it.
- `discovery/ranking.py` saves and commits each search by itself. Only a search that ran can
  change a position; a failed one leaves everything as it was.
- A thread "enters the top 10" when a search shows it that did not at its check before. The first
  check of a search flags nothing. `ranking_searches` remembers which were checked and when.
- Temporary failures are left to the queue's retries. Finished searches then come from the cache.

## Fresh scan
- `discovery/fresh.py` runs daily for each organization that has something to search, unless
  `discovery_settings.paused` is true. That switch stops both kinds of scan, also by hand.
- Fresh scans leave one search per query for every Monday left in the month, today included, so
  the weekly ranking scans can always run (`discovery/budget.py`).
- `discovery/router.py` has the controls. On a page, use `<DiscoveryControls kind="ranking" />`
  or `kind="fresh"` from `components/discovery/`.
- Each active subreddit adds one search inside it, `subreddit_searches`, for the oldest active
  keywords that fit, at most eight. Only the fresh scan runs them, over the past week, once a week:
  at most 5 a month each. Places inside one subreddit are not Google rankings, so the ranking scan
  leaves them out and keeps nothing of the budget for them. Pausing the subreddit ends them.
- The past day is searched daily. The past week is searched the first time, weekly, and after a
  gap in the daily searches, because in between the daily ones already cover it. `fresh_checks`
  remembers both times for each query.
- Per query and month that is at most 36 searches, and 41 with a weekly ranking check. The
  starter plan's 2000 searches are therefore enough for 48 queries.
- A scan commits after each search, so what it found stays when the budget runs out.

## Notifications
- Call `notify(session, kind, recipients, payload, dedupe_key)` before the commit that saves
  the change. Recipients are a permission or user IDs. The key names the event, so a job that
  runs again tells nobody twice.
- `notifications/kinds.py` lists every kind, its payload, who may get it and its default.
- When a job gives up because an outside service is down, it calls `tell_if_down` from
  `notifications/outages.py`. An outage lasts until the service works again for that organization,
  and is told once.
- Emails need nothing from the caller. A job looks for due ones every five minutes;
  `notifications/jobs.py` states when one can be lost or repeated.
- Notifications go after 90 days, read or not, and with their member.

## Platforms
- `platforms/base.py` says what an adapter answers for each step of a reply. Get one with
  `get_adapter(thread.platform)`. Adapters are pure code. Reddit is the only one.
- Scoring, research, verification and approval are shared. No adapter can skip a person's approval,
  the disclosure, the daily limit or the check by the AI.
- `tests/test_platform_steps.py` takes a made-up platform through every step by other rules.

A new platform may only be built after its approval (the product brief, section 22). It must provide:
1. A `Platform` value and a line in `ADAPTERS`.
2. Its searches, and how its links and communities are read.
3. How pasted pages and search results lose people's names.
4. Its limits, and the instructions on length and form for the AI.
5. What a reply may do with and without a confirmed policy, and what to warn an account about.
6. The statuses a person can record, and whether replies have upvotes.

Still tied to Reddit, and to be solved with the second platform:
- Searches and scans, the profile's list and adding a thread by link always use the Reddit adapter.
- Policies: `subreddit` is their only key, and the topics, the AI's instructions and the endpoints are
  about subreddits. `thread_policy` therefore gives other platforms none.
- Posting identities have one `reddit_username`, account age and karma; approvals and published
  replies copy the username. Another platform's reply would carry that name too.
- Community filters and the community in notifications accept only names shaped like subreddits.
- Only replies with upvotes can become examples of style.
- The most text we take in: 10,000 characters for a reply, 40,000 for a post and 50,000 for comments.
- `website/addresses.py` refuses to read Reddit's pages. Another site with such a rule must be added.
- Page texts, and a few messages from the backend, say "Reddit", "subreddit" and "karma".

## Threads
- `threads/` keeps one row per thread and organization, and one finding per search that found
  it. Save search results with `save_results(...)`, then commit before the next search.
- A finding keeps the query's text, not a link to its row, so the history outlives a removed
  query. The best place in `ranking` searches is copied to the thread for sorting. Places
  in `fresh` searches are not Google rankings and are never copied.
- `assigned_to` names the member who takes care of a thread. It empties when they leave. A new
  one is told, unless they took it themselves, and every change is in the audit log.
- `status` is only new, saved or dismissed. How far a reply is belongs to the drafts.
- Titles and snippets lose anything that looks like a username before they are saved.
- `text_intake.py` keeps the post and comments a person pasted; the platform's adapter removes
  names, votes and buttons first. Read them only with `thread_text(session, thread_id)`, and never pass them to
  logs, job arguments, the audit log or notifications. Dismissing a thread deletes them at once.
- Otherwise a daily job deletes them `REACH_THREAD_TEXT_DAYS` after they were added. Publishing a
  reply must call `keep_after_publishing`, which counts those days from then instead.

## Automatic drafts
- `replies/automatic.py` runs every five minutes and does nothing unless
  `REACH_AUTOMATIC_DRAFTS_PER_DAY` is above 0. It takes the best recent threads, fetches their
  text through a research tool that can read whole threads (today Dialog's), and starts the usual
  research, drafts and checks. A person still edits, approves and posts.
- It asks for a text only if a draft will follow: an Admin confirmed the subreddit's policy and
  that lets the AI write. The text goes through `save_text`, which removes names, and is deleted
  like a pasted one. Each thread is tried once.
- AI work belongs to a person, so it runs for the Admin who confirmed the policy, and stops when
  they may no longer edit drafts. Its job is `prepare_reply_unasked`, which is what the limit counts.

## Scores
- A scan does its searches inside `scoring_afterwards(session)` from `scoring/jobs.py`,
  which then calls `score_new_threads(session)`, also when the scan gives up early.
  Threads of the last week that most searches found come first, because a daily limit applies.
  `score_with_full_text(session, thread_id, text)` scores one thread again. Both commit.
  Adding a thread's text starts that as the job `score_added_text`.
- The AI only rates. Code decides the total, `is_opportunity`, the versions and the model name.
  Each thread is its own request, so text in one thread cannot influence another's rating.
- A thread has one score, which a new assessment replaces. A snippet never replaces full text.
- Google position, age, weights and rules change without the AI. A score keeps the values it was
  calculated with, and `refresh_scores` redoes those that differ: after a scan, after a change
  of weights, and daily for age. So a total can lag behind a thread's age by up to a day.
- The AI's sentence about a full text goes when that text is deleted or replaced: triggers on
  `thread_content` empty `reason`. The ratings and the total stay.
- A changed product profile or prompt does not score old threads again.
- The list filters and sorts on copies in `discovered_threads`. Only `scoring/service.py`
  writes them, holding `lock_threads`. List opportunities by `is_opportunity`, not by total.

## Subreddit policies
- `policies/` holds the rules as pure code. Its package description lists what every unclear
  or contradictory case becomes.
- Turn an AI proposal into a suggestion with `recommend_policy`, and save only what
  `confirm_policy` returns. Everything that drafts or checks a reply asks the adapter's
  `reply_terms`, which on Reddit is the one in `policies/`.
- Drafting gets the policy in force from `thread_policy(session, thread)` in `policies/service.py`.
  On Reddit, None means no draft.
- Policies are keyed by the subreddit's name and do not depend on the profile's list. Taking
  a subreddit off the list, or adding it again, neither ends nor revives its policy. The
  overview also shows unlisted subreddits that have one.
- Confirmed versions are never changed; triggers refuse it. The highest version is current.
  An Admin records a re-check of unchanged rules by confirming the same proposal again.
- Confirming sends the version it was based on and gets 409 if someone confirmed in between.

## Reply verification
- `verify_reply` in `replies/verification.py` runs before approval and after every edit. Its table
  says what each finding leads to. The AI labels sentences and quotes evidence; code decides,
  so the AI can only make the result stricter. An AI failure is `not_checked`, never a pass.
- Approve only when `verification.allows_approval_of(text)`, with the exact text to be approved.
- Its prompt in `replies/judge.py` must not share text with the drafting prompt.

## Research and drafts
- `replies/` keeps one project per thread, with at most three drafts: `answer` and `comparison` by
  the AI, and `own` by a person. A draft is a list of revisions that never change; the highest
  number counts. Every change names the revision it was based on.
- `prepare_reply` makes research and both drafts. Skipped and human-written-only communities get
  the research only. `what_is_missing` in `service.py` decides this for endpoints, jobs and page.
- The AI returns sentences, each with the numbers of its facts. `writing.py` puts the text
  together: it adds the poster's disclosure word for word, and the experience slot. A person's
  experience goes in unchanged and is never sent back for rewording.
- A draft that breaks a rule goes back to the AI once. What is still wrong is saved in `problems`.
- `answer` is never written with the product, so there is always a choice without it.
- Passages given to the AI are copied to `reply_passages` and go with their source. One supports a
  claim only while the knowledge base still says exactly that.
- Verify only through `verify_revision`. A result is current while its `basis` equals `basis_of`
  now, so a new policy, poster, thread text or fact calls for a new check. Approve only a current one.
- Triggers on `thread_content` remove research and verifications when that text is deleted or
  replaced. Deleting it also empties revisions that repeat 8 or more of its words in a row. So
  approvals and published replies must copy the text and outcome they need.
- Save anything drawn from the thread only after `require_same_text`, in the same transaction.

## Approval
- States up to Verified are worked out from what exists. From Pending approval on they are the
  status of a row in `reply_approvals`: one submitted revision. A thread has at most one that is
  pending, approved or published (a unique index), so it never gets two replies.
- `STEPS` in `replies/approvals.py` lists every allowed step and the permission it needs. `move` is
  the only code that changes a status. `replies/workflow.py` checks what else must be true.
- Approving needs the newest revision, a current verification that allows it, a usable poster, room
  under the daily limit, and no near-copy of a reply approved or published in another thread (the
  newest 300). The text, poster, disclosure and approver are copied; a trigger protects the copy.
- When a thread's text is deleted, a trigger empties the approved copies that repeat it and are not
  published or tracked; a published reply keeps its text, the publisher's own public writing.
- From `open_for_publishing` until the end of that UTC day, or until it is marked published or sent
  back, edits, AI rewrites, another poster and dismissing the thread get 409 `being_posted`.
- `add_revision` ends the request of that draft, whoever or whatever wrote the new version. Choosing
  another poster ends an approval, and dismissing the thread ends any open request.
- The limit counts replies naming the product, per poster and UTC day: published today, or approved
  and still waiting. Lock the thread first, then `lock_approvals`, never the other way around.
- Nothing ever posts by itself. `replies/publishing_router.py` hands the text to its publisher
  (`open_for_publishing` checks everything again), and records where they posted it.
- `published_replies` holds its own copy, frozen by a trigger, because approvals and thread texts may
  go. One per thread. We only parse the address; whose comment it is, the publisher has to know. The
  status is "unknown" until a person says what they saw. Point later tables at (organization_id, id).
- `replies/account_warnings.py` joins the adapter's warnings about the publisher's account with ours
  about their recent replies. Warnings never block.

## Published replies
- `record_check` in `replies/status_checks.py` is the only code that changes a published reply's status
  and upvotes, which people enter by hand. Each check is kept; the record copies the newest by the
  time the person looked, not by when they told us.
- Marking a reply removed tells its publisher and the reviewers, once each time it becomes removed.
- `replies/reminders.py` runs daily and reminds the publisher after 1 and 7 days, unless somebody
  looked since that day came or the reply is known to be gone.
- `ranking_searches` adds one weekly search for a thread with a published reply when none of the
  organization's searches covers it any more. Such a search never adds new threads. A thread added by
  link that no search has ever found has nothing to be checked with, so it stays "not checked".
- `replies/style_examples.py` holds the only rule for which published replies may be examples of style,
  from recorded checks. Reviewers switch each one on. Whether the AI gets it is decided when drafts
  are written, so a removed reply drops out by itself. Examples go to drafting only, as data: never
  to research or verification, so they support nothing. They count as past replies for the
  similarity check, which drafts are now also held to before they are saved.

## Visits and leads
- `reply_results` holds numbers people give us, by hand or in a CSV file. We track nobody: no redirects
  and no counting of our own. A tagged link lets the customer's analytics count, under its own consent.
- People choose the evidence and code derives the label (`allowed_evidence`). A lead credited to a reply
  needs `tagged_link` or `told_us`; other leads stay without a reply. The database checks this too.
- There is one number for each metric, reply, day and evidence, so importing a file again adds nothing.
  An import sends back the fingerprint of its preview and gets 409 if something else would be added.
- No column takes free text, so names, email addresses and spreadsheet formulas cannot be saved.
- The campaign tag names the thread (`reddit-1abcde`), because the link is made before the reply is
  posted. Links are offered only where the confirmed policy allows links and naming the product.
- Analytics sums with `results/totals.py`. Never add different labels together. Sums by keyword overlap.

## Analytics
- `analytics/figures.py` defines every figure: what it counts, out of what, and which date decides. The
  API sends these words, and the page shows them. Change a figure and its words together.
- Use `total_figures`, `figures_over_time` and `breakdown` from `analytics/report.py` elsewhere too. Each
  runs a fixed number of grouped queries (`counts.py`). Visits and leads come from `results/totals.py`.
- A figure without a basis is None with a reason. A count is 0 only where we can know it:
  threads and high-intent opportunities once a thread exists, live and removed once a status is known.
- What people told us, such as reply survival, says so (`basis`) and is never called measured by us.
- A CSV file for a spreadsheet passes each value through `csv_cell` from `csv_cells.py`.

## Overview
- `GET /overview` holds what is about right now: setup, what waits for this person, open opportunities
  and recent activity. Figures and charts come from the endpoints of analytics and AI visibility.
- Something new that waits for people is a function in `overview/attention.py` with one query and the
  permission of those who can act on it, and its words in `attention-list.tsx`.
- Each part runs in a savepoint. One that fails is named in `failed`, and the others are still shown.

## AI visibility
- `visibility/` has one run per organization and ISO week, with one result per engine and
  question. Starting again in the same week only asks what is missing or failed.
- Results keep a copy of the question, so its history survives edits. No number mixes engines,
  and a missing answer is never counted as "not mentioned".
- Mentions are found by the rules in `visibility/mentions.py`, without AI. The names come from
  the confirmed profile. Our own AI judges only the sentiment, which stays empty if that fails.
- `REACH_AI_ENGINES` switches engines on for everyone. The clients are in
  `providers/web_engines.py`. When a run ends, `tell_people` announces the report, and each
  engine that answered nothing.
- Gemini is asked without Google Search. Google's terms for "Grounding with Google Search" (March
  23, 2026) forbid analyzing such answers, collecting their links by automated means, and showing
  them to anyone but the person who asked, and allow storing them only in narrow cases. Do not
  add the tool without Google's written permission. `searched_web` is false for answers from
  memory; screens must say so.
- Google's general API terms forbid permanent copies of content, so Gemini's texts go after 30
  days (`delete_old_answers`) and only the numbers stay. The 30 days are our choice. We found no
  limit for OpenAI and Perplexity: those answers stay until the organization is deleted.
- OpenAI requires inline citations to be shown as clear, clickable links: draw them from
  `citation_marks`. Perplexity allows showing answers only inside our app.

## Demo data
- `demo/` fills one made-up organization, known by a fixed ID. Each area adds a file with `add(demo)`,
  which uses the area's services as `demo.access(Role.X)`, and one `Part(table, add)` in `demo/seed.py`.
- A part runs only while its table is empty there. Label its texts as demo data and send no email.
- Demo drafts and checks come from `demo/writing.py`, which stands in for the AI with prepared answers.
  Our own rules check them for real, so a text that breaks one fails the demo's tests.

## Integrations
- `GET /integrations` says for each outside service whether it is connected, a stand-in or not set
  up, and nothing else: no key, provider or model. Keys belong to the installation, never to an
  organization. A new outside service gets a line in `integrations/router.py` and on the page.

## Own-subreddit app
- `subreddit-app/` runs on Reddit's platform and is not connected to us, because Reddit's rules do
  not allow it. `subreddit_app/` here only holds the answers, their approval and the export that a
  moderator pastes into the app. `docs/own-subreddit-app.md` has the rules and what they block.

## Screens
- Every screen of an organization lives under `frontend/src/app/organizations/[organizationId]/`.
  Its layout asks for sign-in and finds the organization. `useOrganization()` gives the name,
  `can("permission")`, `apiPath("/threads")` and `pagePath("/team")`.
- A page has a small server `page.tsx` for its title and a client component beside it that starts
  with `<PageHeader>`, which holds the only h1. The layout provides `<main>`.
- The menus around a page are in `components/shell/`. `navigation.ts` lists the sidebar's entries and
  the permission each needs. Pages below an entry put `<Breadcrumbs>` above `<PageHeader>`.
- Query keys start with `["organizations", id]`. Lists handle loading, empty, error and success.
- Forms use `useApiForm(schema, { defaultValues })` from `src/lib/use-api-form`, which puts the
  backend's refusals next to the inputs.
- Tests render a page with `renderInOrganization(page, permissions)` from `src/test/organization`
  and answer its requests with `stubBackend` from `src/test/backend`.
- Settings has one address per section, listed in `settings/settings-frame.tsx`.
- `/invitation` keeps its token in this tab's session storage (`lib/auth/invitation.ts`), because
  signing in loads new pages. Joining, "Not now" and signing out forget it.
- Charts are in `frontend/src/components/charts`: `LineChart` over time and `BarTable`. Null is a
  gap, never 0. Give a thing the same `slot` (color and shape) in every chart.
- The Reply Studio has three panels from the `xl` width on, each scrolling by itself (`panels.tsx`).
  Below that the same elements stand in two columns or one, changed only by styles.
- The Reply Studio keeps every text being typed in `studio.tsx`, with the version it is based on.
  A newer version on the server then shows as a conflict. `count-words.ts` copies the rule in
  `replies/checks/words.py`: change both together.

## Browser tests
- `npm run test:e2e` in `frontend/` starts the real backend, worker and a production build of the
  frontend, and stops them at the end. `scripts/e2e_settings.py` refuses real keys, real providers
  and any database whose name does not end in `_e2e_test`. The scheduler does not run.
- Write one spec for each area in `frontend/e2e/`, with `test` from `test.ts`. `organizations.ts`
  gives an owner with a finished setup (`newOwner`), someone with another role (`newColleague`) and
  the demo data (`openDemo`), which all specs share, so only look at it.
- Wait for a job with `expectJobResult(locator)`, never with a sleep. Check each screen with
  `expectAccessible(page)`. The worker writes to `frontend/test-results/worker.log`.
- The only website is the made-up one in `scripts/e2e_website.py`, at every `*.example` address. The
  block on private addresses stays on: like the backend tests, the worker's start script replaces the
  name lookup and the connection. The app has no setting for that.
- `scripts/e2e_ai.py` is the AI and the Google search of the worker. It answers research, drafts, checks,
  scores and rules from what it is given, so the app's own checks really run, and "Sample text" to the
  rest. Some words in a text or search make it fail. Threads about an "inbox" are opportunities.
- `scripts/e2e_plans.toml` is the only plan there, with 4 drafts a month. Preparing a reply uses 2.
- `whole-path.spec.ts` is the product brief section 27, only through the page. `failures.spec.ts` has the failure
  paths. `replies.ts` arranges policies, posters and threads, and answers in place of reddit.com.

## Decisions
| Date | Decision | Why |
|---|---|---|
| 2026-12-28 | SQLAlchemy 2.0, not 2.1 | fastapi-users 15 requires below 2.1 |
| 2026-12-28 | fastapi-users for login | Tested password hashing and session tokens; it gets security fixes but few new features |
| 2026-12-28 | Dramatiq on Redis for jobs | Suits our synchronous code; retries with backoff and time limits built in |
| 2026-12-28 | Backend stays at the root of this folder, frontend in `frontend/` | Keeps working code in place |
| 2026-12-28 | Disclosure belongs to a poster, not the organization | the product brief section 9 |
| 2026-12-28 | A thread is identified by platform and post id | Some valid Reddit links do not name the subreddit |
| 2026-12-28 | Exact vector search inside one organization, stored as `halfvec` in the row | An approximate index can miss results under row-level security; this layout was 4 times faster than the default |
| 2026-12-28 | Unclear AI-writing rules mean no draft until an Admin settles it | the product brief section 13: unclear never means permission |
| 2026-12-28 | One AI request per thread, several at once | An instruction hidden in one thread cannot reach another, and a bad answer costs one thread |
| 2026-12-28 | Serper for Google results | Google's own API is closed to new customers. Serper is cheapest and documents no surcharge for `site:` |
| 2026-12-29 | A draft can be copied only once it is approved, by its publisher | the product brief section 15 lists "copy" for drafts, but copying earlier would let unapproved text be posted. The draft card says when it is possible |
| 2026-12-29 | Organizations connect their own research tools over MCP | Google results need a paid key. One tool can stop, so it must be replaceable without a release |
| 2026-12-30 | Automatic drafts may fetch a thread's text through a research tool, off by default | Pasting each post by hand was too slow. Approving and posting stay with a person |
| 2026-12-30 | Any AI service with an API like OpenAI's can be chosen, besides Claude | Whoever runs the app brings their own key. One client covers them all; the output is checked the same way |

## Tests
The `engine` fixture has the app's rights. Use `owner_engine` for work the app may not do, such
as creating tables or looking at other connections.

Tests commit to a real Postgres database that is erased on each run. Set
`TEST_DATABASE_URL` (name must end in `_test`) to run several copies at once.
