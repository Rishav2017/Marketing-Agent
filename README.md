# Markie: SEO article pipeline

One durable pipeline: topic + keyword in, published article out, with a human approval in the middle.

```
research -> brief -> (draft -> claim check, at most 3 times) -> checks -> [approval pause] -> publish -> track
```

## Run it locally

Needs Node 20.9+, pnpm, Docker and the Supabase CLI.

```bash
pnpm install
supabase start            # Postgres + Auth; applies supabase/migrations
cp .env.example .env.local   # fill in from `supabase status`
pnpm seed:user            # creates the login from SEED_USER_EMAIL / SEED_USER_PASSWORD
pnpm dev
```

Sign in, start a run, wait for "Approval needed", approve.

`MARKIE_MODEL_PROVIDER` picks the model (restart `pnpm dev` after changing it):

| Value | What runs |
| --- | --- |
| `fake` | A scripted model. No key, instant, canned text. |
| `claudecode` | Every model call shells out to `claude -p`, using this machine's Claude Code login. Claude Code's own tools, MCP servers, settings and CLAUDE.md are switched off, so it acts as a plain model and the research agent still only has the pipeline's three tools. Slow: a run takes a few minutes. |
| `anthropic` | The Anthropic API. Needs `ANTHROPIC_API_KEY`. |
 The stub CMS writes each published post to `.stub-cms/`.

`MARKIE_RESEARCH_PROVIDER` picks the research data:

| Value | What runs |
| --- | --- |
| `stub` | Fake SERP, keyword and page data. |
| `dataforseo` | Real data from DataForSEO: Google SERP, keyword volume and difficulty, related keywords, and competitor page content. Needs `DATAFORSEO_LOGIN` and `DATAFORSEO_PASSWORD` (the API credentials from app.dataforseo.com/api-access). The market is set by `MARKIE_SEO_LOCATION_CODE` and `MARKIE_SEO_LANGUAGE_CODE`. |

### Google (Search Console and Analytics)

Each org connects one Google account at `/google`; access is read-only and the refresh token is stored encrypted.
To enable it:

1. In Google Cloud Console, create a project and enable the **Google Search Console API**, **Google Analytics Data API**
   and **Google Analytics Admin API**.
2. Configure the OAuth consent screen (External). While it is in "Testing", add each Google account that should be
   able to connect as a test user.
3. Create an OAuth client of type **Web application** with the redirect URI
   `http://localhost:3000/connect/google/callback` (in production: `<MARKIE_APP_URL>/connect/google/callback`).
4. Put the client ID and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, set `MARKIE_ENCRYPTION_KEY`
   (`openssl rand -base64 32`), and restart the server.

To check DataForSEO credentials and see real output:

```bash
MARKIE_LIVE_DATAFORSEO=1 node --env-file=.env.local node_modules/vitest/vitest.mjs run tests/dataforseo.test.ts -t live
```

```bash
pnpm test        # unit tests, then the workflow integration test on the real durable runtime
pnpm typecheck
```

## How it is put together

Adding an agent? Read [docs/AGENT_STANDARD.md](docs/AGENT_STANDARD.md): the capability contract, the
rules every agent must follow, and `pnpm new:agent <name>` to scaffold one.

| Where | What |
| --- | --- |
| `src/capability.ts`, `src/capabilities/` | The capability contract and validator, one module per agent, and the static registry. |
| `workflows/seo-article.ts` | The spine. Fixed order of durable steps; the approval is a workflow hook the run suspends on. |
| `src/nodes/` | One pure function per node, dependencies passed in. Testable without the runtime. |
| `src/nodes/research.ts` | The only agent: a `ToolLoopAgent` with three read-only tools, a step cap and a cost cap. |
| `src/nodes/publish.ts` | Outbox + idempotency key. The only code that touches the CMS. |
| `src/model.ts`, `src/model-claude-code.ts` | Model selection by env, and the `claude -p` provider. |
| `src/tools/` | Research tools (stub and DataForSEO) and the stub CMS. |
| `src/run-node.ts`, `src/budget.ts` | Budget gate, trace span and ledger row around every node. |
| `src/db/client.ts` | Every query runs as the `markie_app` role with `app.org_id` set, so RLS always applies. |
| `workflows/seo-audit.ts`, `src/audit/`, `src/tools/crawler.ts` | Site audit: crawl, checks, issue catalogue, health score. |
| `src/handoffs/audit-to-article.ts`, `app/(app)/articles/new/` | The first connection between two agents: a thin-content audit finding starts an article run, after a person confirms the suggested topic and keyword. The run records where it came from in `runs.source`. |
| `workflows/reddit-scan.ts`, `src/reddit/`, `src/tools/thread-search.ts`, `app/(app)/reddit/` | Reddit agent, stage 1: finds Reddit threads on Google for the organisation's keywords and competitors, and scores each as an opportunity. Posts nothing and never contacts Reddit. |
| `src/tools/thread-research.ts`, `src/research/`, `app/(app)/admin/research-tool/` | The replaceable source of recent Reddit threads: the contract, the MCP client and sign-in (ported from Reach Copilot), and the admin-only page for the one shared connection. |
| `src/google/`, `app/connect/google/` | Google connection: OAuth, encrypted token storage, Search Console and Analytics clients. |
| `supabase/migrations/` | Schema. Every table has `org_id` with RLS enabled and forced. |
| `app/` | Login, run list, run page with the approve / reject form. `app/actions.ts` starts agents through the registry. |

Rules worth keeping:

- Research never gets the CMS, and the publish step never gets a model or research tools.
- Fetched page content is data. The research agent can only fetch URLs from the SERP or the user's
  competitor list, and its only output is a payload of Facts with length-capped fields.
- Drafts are grounded. A Fact from a page is kept only if its quote is really on that page. The draft
  cites Fact ids for every checkable sentence, and the claim check (`src/nodes/claim-check.ts`, rules in
  `src/grounding.ts`) rejects unknown ids, numbers that are not in the cited Fact, any number, price,
  percentage or date outside a cited claim, and any superlative or comparison outside a cited claim in a
  sentence that names a product, company or service. Comparisons in general advice are allowed. One
  model call then reads each claim against its evidence. A failing draft is rewritten at most twice, then the run ends as `needs_human` without ever
  asking for approval.
- The draft step refuses to run unless research read at least one competitor page and verified two
  Facts from it, or recorded an explicit Fact saying why it could not.
- Brand voice is advisory: it is shown to the reviewer and never fails the checks.
- A run publishes at most once: `outbox` has a unique `(org_id, idempotency_key)` and the CMS call
  carries the same key.
- A run stops with status `halted` when it exceeds `MARKIE_MAX_MODEL_STEPS` or `MARKIE_MAX_COST_USD`.

### Reddit agent

A Markie-native port of the discovery and scoring half of Reach Copilot (the `reach-copilot` branch),
built on the agent standard and Markie's one database. The search patterns, link rules, username
removal, prompt and scoring formula are ported from it, and `tests/reddit.test.ts` checks them against
answers produced by Reach Copilot's own code.

- A person types the profile on `/reddit`: what the product does, keywords, competitors, subreddits.
  Nothing in it is read from the web.
- A scan turns the profile into at most 20 Google searches ("best {keyword} reddit",
  "{competitor} alternative reddit", "{competitor} vs", "switched from {competitor}", and one search
  inside each subreddit) and runs them on the search provider already in use (`MARKIE_RESEARCH_PROVIDER`).
- Only links to Reddit threads are kept, one row per thread per org. Usernames are removed from titles
  and snippets before anything is stored, and no author is stored.
- Each thread is rated by its own model call, with no tools, through the shared budget gate and ledger.
  Thread text is sent as JSON data and the answer must match a strict shape or the thread stays unrated.
  At most 30 threads are rated per scan, and a thread that was rated before is not asked about again.
- Code computes the score from the ratings: buyer intent 30, product relevance 25, problem fit 20,
  Google visibility 10, audience fit 10, recency 5. An unknown dimension counts for nothing. A thread
  rated irrelevant, or under 10 on product relevance, is not an opportunity.

**New threads (the research tool).** A second kind of scan finds threads from the past week through a
research source instead of Google. They come with a post date, so recency counts in the score, and
with no Google position.

- The source is replaceable: `MARKIE_THREAD_SOURCE` is `off` (default), `stub`, `mcp` or `custom`. See
  "A replaceable tool" in [docs/AGENT_STANDARD.md](docs/AGENT_STANDARD.md).
- `mcp` is one connection for the whole platform, set up once at `/admin/research-tool` by someone
  listed in `MARKIE_ADMIN_EMAILS`: today Dialog's hosted server (`https://mcp.dialog.tools/mcp`, signed
  in through its own page with OAuth and PKCE), later any MCP server by changing the address. The
  tokens are encrypted with `MARKIE_ENCRYPTION_KEY` in a table no organisation's session can read.
- Only a read-only search is ever called; a tool whose name or description says it writes is refused.
  Only link, title, date and a short snippet are kept, never authors.
- Every organisation's searches go through that one account, so each organisation is limited to
  `MARKIE_RESEARCH_DAILY_SEARCHES` research searches per 24 hours. When the sign-in ends or the tool
  is down, customers are told new-thread scans are temporarily unavailable, admins see the reason on
  the admin page, and ranking scans keep working.
- Unlike ranking scans, this path does lead to Reddit's API: the research tool calls it on its own
  servers. Read Dialog's terms, and Reddit's commercial API terms if you self-host, before customers
  use it.

## Not built yet

- The research tool has been tested against a stand-in server only. The real Dialog sign-in and a real
  search have not been run: that needs an admin with a Dialog account to click "Sign in".
- Reddit agent, later stages: a product fact sheet, drafting replies from pasted thread text, the claim
  check and approval for replies, and posting by hand. Stage 1 only finds and scores threads.
- Dates for ranking scans: the Google search provider rejected every date filter tried (`search_param`
  and `date_from`), so threads found only by a ranking scan have no date and recency is left out of
  their score.
- Suggesting the Reddit profile from the website, per-org scoring weights, re-rating a thread when the
  profile changes, and a thread's saved / dismissed status.

- Rewriting a thin page. An article started from an audit finding is a new, separate article on the page's
  topic; the page itself is unchanged, so the finding stays until the page gets more content.
- Starting an article from other audit findings. Only thin content is eligible today.
- "Edit and re-check" for a run that ended as `needs_human`; today the only way forward is a new run.
- Known gap in the claim check: a figure spelled out in words ("ninety percent") has no digits, so the
  code pass does not see it. The model pass is the only backstop, and the draft prompt forbids the dodge.
  The same goes for a product the research never touched, named as the first word of a sentence.
- Facts about the publisher's own product: drafts make no factual claims about it yet.

- A real CMS: publishing still goes to the stub.
- DataForSEO request costs are not counted in the run budget, which covers model usage only.
- Traces go to whatever `OTEL_EXPORTER_OTLP_ENDPOINT` points at; nothing is configured locally.
