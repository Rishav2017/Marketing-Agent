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

**Stopping a scan.** "Stop scan" on a running scan marks it `stopped` first, so a step already on
its way cannot move it on, scores the threads it had already rated, then cancels the workflow
(`stopScan` in `src/reddit/run.ts`).

**Thread status.** A person marks a thread saved, replied or dismissed (`src/reddit/status.ts`); it
starts as new. "Replied" means they replied on Reddit themselves: Markie posts nothing. A link to
their comment can be kept if it leads into the same thread. A later scan that finds the thread again
leaves the status alone. Dismissed threads are hidden from the lists, are not rated, and are not
reported to the brain. Not built: checking later whether a reply is still up.

### The brain

The brain connects the agents. It never does an agent's work: it reads what they produced, proposes
the next action, and starts an agent through the registry only when a person approves.

```
 agents ──report──► results board ──rules──► proposals ──you approve──► registry starts an agent
 (results())        agent_results            brain_proposals             (createAndStart)
```

- **Results board** (`src/brain/board.ts`, table `agent_results`). Each capability's `results()`
  reports what it produced in one shape. Today: the latest audit of a site and its thin pages,
  every article run and its status, and Reddit threads that scored 40 or more.
- **Rules** (`src/brain/rules.ts`). Each is one pure function from the board to drafts:

  | Rule | When the board has | It proposes |
  | --- | --- | --- |
  | `thin-page-article` | a thin page with no article for it | an article (the first handoff, now one row) |
  | `reddit-question-article` | threads scoring 60 or more from one keyword, and no article with that keyword | an article answering them |
  | `article-reddit-scan` | a published article | a Reddit scan for its keyword |
  | `stale-audit` | a site last audited more than 30 days ago | a new audit |

- **Proposals** (`src/brain/proposals.ts`, table `brain_proposals`, page `/brain`). A person approves,
  edits the marked fields, or dismisses.

What keeps it safe:

- Nothing starts without approval. An approval is claimed before the agent is started, so a double
  click starts one run, and the input is checked against the capability's own schema.
- A proposal exists once per rule and key. Dismissed stays dismissed; one whose evidence is gone is
  withdrawn. A rule has at most 5 open proposals.
- A chain stops after 2 steps: work the brain started carries its depth onto what it produces, and
  results at the limit propose nothing.
- One weekly budget across all agents (`MARKIE_BRAIN_WEEKLY_COST_USD`, default 20): once the model
  cost of the past 7 days reaches it, the brain starts nothing. Each agent keeps its own cap.
- The brain plans only from the board. Text from the web on it (a page title, a thread title) is
  shown, and offered in a field a person must confirm; it is never followed.

**Chat** (`src/brain/chat.ts`, table `brain_messages`, the panel on the right of every page). One
model call per message, with no tools. The model gets the results board and the open proposals as
JSON and can do two things: answer, and offer one suggestion. A suggestion is stored as a proposal
under the rule name `chat`, so it waits in To Do like any other and starts nothing until approved.
Chat cost counts in the weekly budget, there is a limit of 100 messages per organisation per day,
and at most 5 chat suggestions can be open at once.

**The app's layout.** Sidebar: Home (today's items), Analytics (the earlier dashboard), To Do
(`/brain`), Context (what the agents know: product, websites, connections), Library (what they
produced), and Channels, one per registered capability. Calendar and Automations are shown locked:
they need scheduling, which is not built.

A Reddit scan can now be for one topic: `{ kind, keywords }` searches for those keywords instead of
the profile's. The profile is still needed, because threads are rated against its description.

## Not built yet

- Chat, later: streamed replies (an answer takes about 25 seconds through the Claude Code provider),
  several conversations, mentioning one agent, and attachments.
- Brain, later: a model that ranks proposals or writes a weekly plan, automatic starts for low-risk
  rules, a schedule (the brain runs when `/brain` is opened), and rules for agents not built yet.
  Thin pages such as "Contact us" are proposed like any other: the audit reports them, and they are
  dismissed by hand.

- Dialog's search returns titles without post text, so new threads are rated from the title alone.
  A scan rates 30 threads in no particular order, and a real new-threads scan found 91.
- Reddit agent, later stages: a product fact sheet, drafting replies from pasted thread text, the claim
  check and approval for replies, and posting by hand. Stage 1 only finds and scores threads.
- Dates for ranking scans: the Google search provider rejected every date filter tried (`search_param`
  and `date_from`), so threads found only by a ranking scan have no date and recency is left out of
  their score.
- Suggesting the Reddit profile from the website, per-org scoring weights, and re-rating a thread when
  the profile changes.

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

## LinkedIn posts

The LinkedIn agent (`linkedin-posts`, `src/linkedin/`) drafts posts for a person to edit, approve
and post. **It posts nothing**: this stage has no connection to LinkedIn at all. "Copy and open
LinkedIn" copies the approved text and opens LinkedIn's own composer; the person pastes and posts.

- **What it writes from.** The product profile (the one on the Reddit page) and the topics of the
  organisation's published articles, plus the voice guide. Nothing from the web. All of it goes to
  the model as JSON data, and the model has no tools.
- **One model call per post**, one after another so each knows the angles already used. Each call
  goes through the budget gate and the ledger (`node_runs.linkedin_batch_id`). A rewrite is one
  more call, charged to the same batch, at most 5 per post.
- **Checks in code, not by a model** (`src/linkedin/checks.ts`). A figure that is not in the
  product profile, a link, more than three hashtags, hype words and length are shown above the
  post as things to check. They warn; they do not block. They run again after every edit.
- **Statuses.** draft, approved, posted, dismissed. Only an approved post can be marked posted, and
  the optional link must be an https linkedin.com address.
- **Limits.** `MARKIE_LINKEDIN_DAILY_DRAFTS` drafts per organisation per day, 1 to 5 per request.
- **Brain.** `article-linkedin-post` suggests one post for an article published in the last 14
  days that has none yet, two suggestions at most.

### Posting to LinkedIn directly

Optional, and off until `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` and `MARKIE_ENCRYPTION_KEY`
are set. The drafting agent still has no way to post: posting is a separate step
(`src/linkedin/publish.ts`) that a person starts, with no model in it.

- **Connect.** Each Markie user connects their own LinkedIn account at `/connect/linkedin`
  (LinkedIn's sign-in and consent page; scopes `openid profile w_member_social`). The access token
  is stored encrypted in `linkedin_connections`, one row per user. LinkedIn gives standard apps no
  way to renew it, so the person connects again after 60 days.
- **Post.** "Post to LinkedIn" on an approved post sends exactly the stored text as a public post
  by that person. The post is claimed first (`posting`), so it can go out once.
- **Editing an approved post** moves it back to draft: only approved text is ever sent.
- **Outcomes.** Accepted: `posted`, with LinkedIn's id and link. Refused: back to `approved` with
  LinkedIn's reason; a 401 marks the connection as run out. No clear answer (timeout, 5xx):
  `unconfirmed`, which is never retried. The person checks LinkedIn and says which it was.
- **Limit.** `MARKIE_LINKEDIN_DAILY_POSTS` posts per person per day (default 3).
- **Practice mode.** `MARKIE_LINKEDIN_PRACTICE=true` (never in production) needs no LinkedIn app:
  "Connect LinkedIn" connects a pretend account, and posting runs every step in Markie with a
  stand-in that makes no network request. The confirm step lets you choose whether LinkedIn
  accepts, refuses or does not answer. Such posts are recorded as `practice`, with no link, and a
  practice connection posts nothing once the mode is off.
- **Not included.** Company pages (LinkedIn's Community Management API needs their review),
  images, links previews, deleting a post.

Not built yet: scheduling, learning from edits, analytics.


## Facebook posts

The Facebook agent drafts posts for the organisation's Facebook Page. It runs on the same core as the
LinkedIn agent (`src/social`): one model call per post, the same rule-based warnings (a figure not in the
product profile, a link, hype words), the same review states, and the same once-only posting. What is
Facebook's own lives in `src/facebook`: its tones (warm, playful, clear), its writing instructions, its
sign-in and its posting call. A new network is a `Channel`, two tables of the same shape, and its own
sign-in and posting client.

- **Drafts**: Channels > Facebook > Write posts. Up to `MARKIE_FACEBOOK_DAILY_DRAFTS` a day.
- **From LinkedIn**: an approved or posted LinkedIn post has "Make a Facebook version". The Facebook agent
  rewords it into one draft, reviewed like any other. The text is read from the stored post.
- **Connect**: "Connect Facebook" sends the person to Facebook's own sign-in, asking for `pages_show_list`,
  `pages_read_engagement` and `pages_manage_posts`. With one Page it is connected at once; with several the
  person chooses, and only the chosen Page's token is kept (encrypted with `MARKIE_ENCRYPTION_KEY`). The
  connection is one Page per organisation, and any member can post to it.
- **Post**: "Post to Facebook" on an approved post sends exactly the approved text to `POST /{page-id}/feed`,
  once. A refusal leaves the post approved with Facebook's reason. No answer leaves it "unconfirmed" for a
  person to settle; it is never sent again. At most `MARKIE_FACEBOOK_DAILY_POSTS` a day for the Page.
- **Practice mode**: `MARKIE_FACEBOOK_PRACTICE=true` (never in production) simulates connecting and posting.
  Nothing is sent to Facebook, and such posts are labelled as practice posts for good.

Setting up the real thing: create an app at developers.facebook.com, add Facebook Login, register
`<MARKIE_APP_URL>/connect/facebook/callback`, and set `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET`. While the
app is in development only people with a role on it can connect; other customers need Meta's review of
`pages_manage_posts` and business verification.

Not built: scheduling, images and video, reactions and comments, and learning from edits. The real sign-in
and a real post have not been run yet; they need a Facebook app.


## X (Twitter) posts

A third network on the shared posts core (`src/social`): drafting, checks, review, rewrite, once-only
posting, practice mode and scheduling all come from there. What is X's own:

- **Channel** (`src/x/channel.ts`): tones punchy / insightful / casual; one post, no thread; no links,
  no mentions. Two extra checks flag a link (X charges more for a post with one) and an @mention.
- **Counting** (`src/x/count.ts`): the 280 limit uses X's count (a link is 23, an emoji 2, CJK 2),
  on the server and in the editor. The weight-1 ranges are from memory of X's twitter-text config.
- **Sign-in** (`src/x/oauth.ts`, `/connect/x`): OAuth 2.0 authorization code with PKCE (S256) as a
  confidential client; scopes `tweet.read tweet.write users.read offline.access`.
- **Tokens** (`x_connections`): the access token lasts two hours and is renewed from the refresh token
  just before posting. Both are stored encrypted. If renewal fails nothing was sent: the post stays
  approved, and the connection is marked for reconnecting only when X refuses the refresh token.
- **Client** (`src/tools/x.ts`): `POST https://api.x.com/2/tweets` with `{ text }`, plus an
  `Idempotency-Key` per press (best-effort on X's side; the claim in `src/social/publish.ts` is the guard).
- **Env**: `X_CLIENT_ID`, `X_CLIENT_SECRET`, `MARKIE_X_PRACTICE`, `MARKIE_X_DAILY_POSTS` (5),
  `MARKIE_X_DAILY_DRAFTS` (15). X bills per post (pay-per-usage; more for a post with a link).

Not built: threads, images, post performance, daily automatic drafts. Not yet tried against the
real X API: every request; whether X accepts a `localhost` callback; the Basic-auth form of the token
request; and the post address shape (`x.com/<user>/status/<id>`), which the API docs do not spell out.

## Search ads plans

The ads agent plans one Google Search campaign for one page. Stage 1 connects to no ad account: the result
is a plan a person reviews and a file they import into Google Ads themselves, so Markie can spend nothing.

1. **Ask**: Channels > Ads. The page the ads send people to, what it offers, what a visitor should do
   there, a daily budget and a keyword match type. Markie does not open the page: the offer is what the
   person types plus the product profile.
2. **Seeds** (one model call): 4 to 8 search terms to start from.
3. **Keywords** (no model): Google Keyword Planner data for those terms, through DataForSEO, with searches a month and click
   price. About 9 cents a plan. Keywords are text from the web: cleaned to letters, digits and a few
   marks, stored and shown, never obeyed.
4. **Plan** (one model call): keywords sorted into 2 to 5 ad groups, with a responsive search ad for each.
   The model names keywords only by their number in the list. Code then holds the answer to the list and
   to Google's limits (3 to 15 headlines of 30 characters, 2 to 4 descriptions of 90): a line that does
   not fit is dropped, a group without enough left is dropped.
5. **Review**: rule-based warnings on each group (a figure or a claim such as "best" or "free" that the
   person never gave, an exclamation mark in a headline). Edit the ad text, remove keywords or groups.
   An edit over a limit is refused, not trimmed. Any edit takes the approval back.
6. **Approve and download**: only an approved plan can be downloaded, as a CSV for Google Ads Editor
   (Account > Import > From file). Every row is Paused.

Up to `MARKIE_ADS_DAILY_PLANS` plans a day. Model calls go through the budget gate and ledger like every
other agent's (`node_runs.ad_plan_id`).

Not proven: the file has not been imported into Google Ads Editor. Its column names are from Google's
help page; the match-type values "Phrase" and "Exact" and the "Ad type" column are not listed there.

### Sending a plan to Google Ads

An organisation can connect one Google Ads account and create an approved plan there as a paused
campaign. Markie has no way to switch a campaign on, change one, or change a budget.

1. **Connect**: Google's own sign-in, asking for the Google Ads permission only. One account is
   connected at once; with several (or a manager account's clients) the person chooses. The sign-in
   is stored encrypted and is the only credential kept. Disconnecting deletes it and asks Google to
   revoke it.
2. **Check**: on an approved plan the person picks a country and, optionally, the most to pay for a
   click. Google Ads validates the whole request (`validateOnly`) and creates nothing.
3. **Confirm**: the page shows the account, campaign name, daily budget and currency, country, bidding
   and the EU political advertising declaration ("none") that will be sent.
4. **Create**: one request with the budget, campaign, country, excluded words, ad groups, keywords and
   ads, everything `PAUSED`, Google Search only, Maximize clicks. Google creates all of it or none.

Sending needs a check that passed after the approval and for the account now connected; any edit
takes the approval back. A plan is claimed before it is sent, so it goes out once. A clear refusal
puts it back with Google's reason. No clear answer leaves it "unconfirmed": Markie never sends it
again, and a person says whether the campaign is in Google Ads. Up to `MARKIE_ADS_DAILY_SENDS` a day.

Setup: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (the same Google app as Search Console), the Google
Ads API enabled on that Cloud project, and `/connect/google-ads/callback` as a redirect address. A new
project may use test accounts only; real accounts need Google's "Explorer" access, applied for in the
Cloud Console. `MARKIE_GOOGLE_ADS_PRACTICE=true` simulates all of it and sends nothing.

Not proven: no request has been made to the real Google Ads API. The request shape is from Google's
REST documentation. The click-price ceiling (`targetSpend.cpcBidCeilingMicros`) and the country ids
are the least certain parts; the check step will show a refusal before anything is created.

## Meta ads plans (Facebook and Instagram)

Writing the plan (part A). It lives under Ads > Facebook and Instagram, and shares `ad_plans` (column `network`) and the daily
allowance of plans with the Google Search plans.

1. **Ask**: the page, what it offers, what a visitor should do, a daily budget, a country and the
   button under the ad (one of Meta's call-to-action types). No EU countries yet: Meta requires
   `dsa_payor` and `dsa_beneficiary` for ads shown there, which Markie does not ask for.
2. **Write** (one model call): the ad's text in up to 3 variations. Code holds them to the lengths the
   Meta Ads Guide recommends for a feed image ad (primary text 50 to 150 characters, headline 27): a
   variation that does not fit is dropped.
3. **Image**: a person uploads one JPG or PNG per plan (Markie makes no images). Its type and size are
   read from the file's own bytes; at least 600 pixels wide, up to 8 MB (Markie's ceiling; Meta allows
   30 MB), with a note when it is not the recommended 4:5. It is stored in the database under the
   organisation's row-level security and served back only to that organisation. The upload is a Route
   Handler because Next.js limits a Server Action's body to 1 MB by default.
4. **Review**: the same rule-based warnings as Search ads, a rough feed preview, edits within Markie's
   own ceilings. Approving needs an image. Any edit or new image takes the approval back.

### Creating a plan in a Meta ad account

Part B: an approved plan can be created in the organisation's Meta ad account as a paused campaign.
Markie never switches a campaign on and has no control that does. It uses the same Meta app as
Facebook posting (`FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`), with its own return address
`<MARKIE_APP_URL>/connect/meta-ads/callback` and the permissions `ads_management`,
`pages_show_list` and `pages_read_engagement`.

1. **Connect**: Facebook sign-in, then one active ad account and one Page the person may advertise
   for. The sign-in (about 60 days) is stored encrypted; disconnecting deletes it.
2. **Check**: Meta validates the campaign request (`execution_options=["validate_only"]`) and creates
   nothing. Only this first request can be checked ahead: an ad set is validated against a real campaign.
3. **Confirm and create**: campaign (Traffic), ad set (the country, Meta's automatic audience,
   Facebook feed only, lowest cost with no bid cap, budget in the currency's smallest unit), the
   image, then a creative and an ad per variation. Campaign, ad set and ads are all `PAUSED`.
4. **Stopping part-way**: Meta takes these as separate requests, so each finished step is saved and
   each create request carries Meta's `X-Client-Idempotent-Key`. A refusal leaves the plan "stopped";
   no clear answer leaves it "unconfirmed". Continue resumes at that step and cannot create anything
   twice. Meta keeps a key for 7 days, so Continue is offered for 6; after that a person settles it.
   Giving up frees the plan and deletes nothing in Meta.
5. A plan cannot be edited once a send has begun.

`MARKIE_META_ADS_PRACTICE=true` simulates all of it and builds no real client (ignored in production).

Not proven against Meta yet (no real request has been made): the ad account list (`/me/adaccounts`,
whose reference page is gone), the Traffic settings (`LINK_CLICKS` billed by `IMPRESSIONS`), whether
Meta wants more fields on the ad set, and the image upload response. Without Meta's App Review and
business verification, only an ad account whose admin is also an admin of the app can be used.

Not built: Instagram placement, deleting a half-created campaign from Markie, AI-made images, video
and carousels, conversion tracking, and performance reporting.

## Ads results

Stage 4: how a campaign Markie created is doing, on its plan under Ads. Read-only: Markie reads from
the ad platform and changes nothing there. No scheduler yet: a person presses Refresh, at most once
per plan every 15 minutes.

- **What is read**: whether the campaign is on (paused, running, in review, rejected, removed) and,
  for the last 30 days, spend, times shown and clicks per day, with totals per ad group and keyword
  (Google) or per ad variation (Meta). Rates are worked out from the counts, not read.
- **Google Ads**: four `googleAds:search` queries (campaign status without dates, so an idle campaign
  is still returned; then `campaign`, `ad_group` and `keyword_view` over an explicit date range).
  Each counts as one operation against the project's daily limit. Days Google leaves out are zeros.
- **Meta**: four reads (the campaign's `effective_status`, its ads' statuses, and `insights` per day
  and per ad). Clicks are link clicks. The sign-in now also asks for `ads_read`, which the Insights
  API names, so a Meta connection made before this has to be connected again.
- **Notes** are rules in code (`resultNotes`), not a model, and say nothing about a part until it has
  been shown a few hundred times.
- **When a read fails** the last good numbers stay, with the reason and their age.
- **Practice mode** shows made-up numbers derived from the plan's id, stored and labelled as practice.
  A real send is never given made-up numbers.

Not proven against either platform yet (no real read has been made): the Google field
`ad_group_criterion.keyword.text` in `keyword_view`, Google's status words, Meta's insight field
names (its field reference page is gone), and what each returns for a deleted campaign.

Not built: conversions (needs tracking on the customer's site), a daily schedule, suggestions from
the brain, and any change to a live campaign.

## Scheduled posts and the calendar

An approved LinkedIn or Facebook post can be given a time (“Schedule” on the post). At that time
Markie posts exactly the approved text through the same once-only publish as “Post now”.

- **How it waits.** `workflows/scheduled-post.ts` sleeps until the time with the workflow library’s
  durable `sleep(Date)` (survives restarts, uses nothing while waiting), then runs one step.
- **The row decides.** `scheduled_posts` is the truth. The step posts only if it can claim its row
  (`scheduled` → `running`) at that moment, so a cancelled or replaced time does nothing, and a
  time fires once. Cancelling the sleeping workflow run is only tidying up.
- **Only approved posts.** Scheduling approves nothing. A post that stops being approved (edited,
  moved back to drafts, dismissed, posted by hand) is taken off the schedule.
- **No silent retries.** If it cannot post (not connected, sign-in run out, refused, daily limit) the
  row is `missed` with the reason; with no clear answer it is `unclear` and a person settles it on the
  post. More than 6 hours late (Markie was not running) counts as missed.
- **Limits.** Up to 30 days ahead. The post goes out as the person who scheduled it. A practice
  connection stays practice.
- **Time zone.** One per organisation (`org_settings.timezone`, UTC until picked on the Calendar page).
- **Calendar.** `/calendar` shows scheduled and missed posts, posts that went out, articles, ad plans,
  Reddit scans and site audits by day (`src/schedule/calendar.ts`, read-only). The grid is the
  Schedule-X package (MIT); entries open the page they belong to.

Not built yet: recurring automations (the “Automations” entry), scheduling anything other than posts.
A waiting workflow stays on the code version that started it (workflow docs, “Versioning”); check how
that behaves on the production host before allowing longer waits.

## SEO sections

The sidebar's SEO group holds Growth Actions, Site Performance (Site Audit, Position Tracking),
Competitive Analysis (Domain Overview, Organic Rankings, Top Pages) and Off Page (placeholders).

**Competitive analysis** (`seo-domain`, `src/seo/domain.ts`). One lookup of any domain fetches its
estimated organic traffic, the top 100 keywords it ranks for and its top 50 pages from DataForSEO
Labs, and stores them as one `domain_reports` row that all three pages read. A finished report is
reused for 7 days, and an organisation may start `MARKIE_SEO_DAILY_LOOKUPS` lookups a day. The
figures are Google estimates, not measured traffic. Keywords and page addresses are text from the
web: stored and shown, never used as instructions.

**Position tracking** (`seo-positions`, `src/seo/positions.ts`). A person adds keywords for a
domain, up to `MARKIE_SEO_MAX_KEYWORDS`. A check runs one Google search of the top 100 per keyword
and records where the domain stands. Google returns redirect links, so the site is read from each
result's breadcrumb; the ranking page's address is therefore not known. There is no scheduler: a
check runs when a person asks, and the brain suggests one when the last is over a week old.

**Growth Actions** (`app/(app)/seo/actions`) reads, it starts nothing: the brain's open suggestions
for the SEO agents, the latest audit's errors and warnings, and tracked keywords at positions 4 to 20.

Two brain rules build on positions: `striking-distance-article` (a keyword at 11 to 20 suggests an
article) and `stale-positions`.

## Outcomes

`outcomes` records what each published thing did: one row is one measurement of one artifact, one metric, one day, from one source. Code is in `src/outcomes`.

- **Artifacts:** `article` (a run), `ad_plan`, `linkedin_post`, `facebook_post`, `x_post`, or `unattributed`.
- **Attribution:** a measured page address is given to an article only when exactly one published article is at that address (`attribute.ts`). No article, or more than one, is stored as `unattributed` with the reason (`no_match` or `ambiguous`, with the candidates). Nothing is guessed.
- **Once per measurement:** a unique constraint on (org, artifact type, artifact id, metric, dimension, day, source). Writing a measurement again replaces it, so every sync can be run again. `dimension` is the keyword for a rank and empty otherwise.
- **Metrics and units** (`metrics.ts`):

| Metric | Kind | Unit |
| --- | --- | --- |
| `published`, `search_clicks`, `search_impressions`, `sessions`, `ad_impressions`, `ad_clicks` | additive | count |
| `ad_spend` | additive | minor units of the row's currency (cents for USD) |
| `rank`, `search_position` | point in time | position, 1 is the top, lower is better |
| `conversions`, `post_impressions`, `post_engagements` | additive | count; named, nothing records them yet |

- **Summaries** (`read.ts`): additive metrics get a total. Point-in-time metrics get first, latest, best and direction, and never a total or an average. Ranks are kept per keyword and money per currency. Every summary lists the ids of the rows it came from.
- **Sources:** `syncOutcomes` fills from Markie's own tables (publications, real posts, position checks, real ad results). `collectSearchOutcomes` reads Search Console and Analytics per page per day when Google is connected. Practice posts and practice ad results are never outcomes.
- **Read API for the brain:** `outcomesFor(tx, type, id, window)` and `outcomeSummary(tx, window)`. Both are read-only and run inside `withOrg`.
- **Screen:** Analytics → Outcomes, with an "Update outcomes" button.

Not proven: the Search Console and Analytics collector has only run against stand-in responses.

## The brain reads outcomes

Rules still decide; outcomes are inputs. `runBrain` works out `OutcomeSignals` once per pass, inside the organisation's transaction, and hands them to the rules as `ctx.outcomes` (`src/brain/outcomes.ts`). Only measurements matched to exactly one article are read. No model is called.

- **Evidence and depth:** an outcome-informed proposal keeps the article's board result as `evidence`, so the depth limit still ends article → climb → article chains. The outcome figures are cited in the reason ("position 14 on 5 Jan → 8 on 19 Jan").
- **`climber-supporting-article`:** an article gained 3 or more places for a keyword and now stands at 4 to 10. Proposes an article on a *different* keyword: one the organisation tracks, that shares a word with the climbing keyword, has no article, and is not on pages one or two. No such keyword, no proposal. The run records `source: { kind: "supporting_article", runId, keyword }`.
- **`clicks-linkedin-post`, `clicks-x-post`:** an article's clicks from search over 28 days are above the organisation's own median (at least 3 articles with data), and there was no post on that topic on that network in 28 days. Articles younger than 14 days are left to `article-linkedin-post`.
- **Order:** `brain_proposals.priority` (0, 10 or 20) and `priority_reason`. An article suggestion whose keyword is itself climbing gets 20; one that shares a word with a climbing keyword gets 10. `listProposals` orders open suggestions by it. A climb on page two only reorders; it proposes nothing new.
- **Common words:** a word in more than half of the organisation's tracked keywords (for example "app") is ignored when keywords are compared, so it neither picks a supporting keyword nor raises a priority. It is worked out from the organisation's own list (`commonWords`), and only once 8 or more keywords are tracked. A short fixed list of filler ("best", "how", "your", "with") is ignored at every size; the two filters work together.
- **One keyword, one article suggestion:** when two rules propose an article for the same keyword in a pass, the rule earlier in `RULES` keeps it.
- **Minimum evidence:** a trend needs two readings at least 7 days apart, within 90 days.
- **Slips:** an article that lost 3 or more places is listed on Analytics → Outcomes. Nothing is proposed, because no agent refreshes an existing article yet.
- **Freshness:** each pass runs `syncOutcomesIfStale`, which re-reads Markie's own tables only when a position check, publication or post is newer than the last recording.

### The supporting article's link

A run whose `source` is `supporting_article` gets one line at the end of its body: `Related reading: [title](address)`, pointing at the published article it supports (`src/nodes/support-link.ts`).

- **Written by code, not the model.** The address comes from the organisation's own `publications`, the title from its own run. The draft prompt and the draft's blocks are unchanged, so the claim check reads exactly what the model wrote.
- **Applied in the draft step, every attempt**, always from the blocks, so a revision or a retried step never adds a second line.
- **Seen before approval.** The line is in the stored body the reviewer reads, and that same body is what is sent to the CMS.
- **No link** when the target is not published, is another organisation's, or its address is not http(s). The article is then written without it.

## Strategy

One versioned record per organisation (`strategies`, `src/strategy/strategy.ts`): a goal from a fixed list, a target line in the organisation's words, a share per channel adding up to 100, audience, positioning, and a brand voice reference (empty until brand voice is a record). Every save adds a version; versions are never changed or removed. Edited on the Context page.

It is an input to the brain, above the capability registry. It starts nothing, no agent reads another through it, and it caps no spending. How it orders suggestions is in `src/brain/strategy.ts`, as three separate things:

1. **Suppression:** a channel with a share of 0 proposes nothing, and its open suggestions are withdrawn. They return when the share does. A decided suggestion is never touched.
2. **Tier:** a rule listed for the goal in `GOAL_RULES` is tier 1 and is listed before every tier-0 suggestion. Goal is not a number added to priority.
3. **Priority inside a tier:** the outcome boost (0, 10 or 20) plus a strategy boost from the channel's share: 40% or more gives 8, 20% or more gives 4, less gives 0. The strategy boost is always below the smallest outcome boost, so a plan number never outranks evidence. The largest possible sum is 28; the column allows 100 and the code clamps.

`priority_reason` names each contribution, and `strategy_version` records which version ordered the suggestion.

**Channel of a rule:** the channel of the capability it proposes (`CHANNEL_OF_CAPABILITY`), not of its trigger. "A published article suggests a Reddit scan" is Reddit work and obeys Reddit's share.

**Precedence, on purpose:** the goal tier comes before outcome evidence. A climbing off-goal suggestion is listed below an on-goal one with no evidence; it is lower, not suppressed. The "signups" goal cannot be checked against outcomes until conversions are recorded.

With no strategy saved, ordering is exactly what it was before. Suggestions made in the chat are a person's own request and are not suppressed or reordered.

Not done yet: audience and positioning are stored and shown but no writing step reads them; they and the product profile are to be reconciled into one source when drafting uses them.

## Brand memory

What the organisation sounds like and what it tried before are kept in stores of their own. The
writing steps read them; nothing is worked out again per run.

- **Voice guide** (`brand_voices`, `src/brand/voice.ts`): free text plus two short lists, "always"
  and "never", typed on the Context page. Every save is a new version and old versions cannot be
  changed. Until one is saved, the built-in guide stands in. An article's draft records the version
  it was written with (`voiceVersion`), and a strategy notes the version current when it was saved.
- **Campaign memory** (`campaign_memory`, `src/brand/memory.ts`): one line per article or post that
  went out, with a verdict worked out by code from outcomes. No model writes or judges it.
  An article **worked** when a tracked keyword gained 3 places or more, or its clicks from search
  in 28 days are above the organisation's median; it **flopped** when a keyword lost 3 places or
  more, or it has no clicks 28 days after publication while click data is being collected; both is
  **mixed**; neither is **too early to say**. Posts are listed without a verdict: nothing reads
  their reach yet. The memory is rebuilt on every brain pass and on "Update outcomes".
- **Who the organisation sells to** has one source: the strategy's audience fields
  (`audienceOf` in `src/brand/brand.ts`). The audience line of the product profile is used only
  until a strategy says who that is. Posts, ads and Reddit scoring all read it from there.

What each writing step is given (`loadBrand`):

| Step | Voice guide | Audience | Positioning | What worked / flopped |
| --- | --- | --- | --- | --- |
| Article draft | yes | yes | no | articles |
| Article brand-voice check | yes | | | |
| LinkedIn, Facebook, X posts | yes | yes | yes | that network's posts (empty until reach is collected) |
| Ads copy | yes | yes | | |
| Reddit thread scoring | | yes | | |

The article writer is not given the positioning: its grounding rules forbid claims about the
publisher's own product. The audience and the memory reach it as tagged data with an instruction
never to state or cite them, and the claim check still reads only the draft's blocks and the
research facts, so a line of memory cannot become a citable fact. An article's topic can come from
a suggestion made from a web page (a Reddit question), so a writing step is told about an earlier
article by its keyword only; the topic is shown to people on the Context page and never sent to a model.

No model call was added: the same calls get longer prompts, through the same budget gate and
ledger. Prompt versions: article draft 2, LinkedIn 4, Facebook 2, X 2.

## X, taken live: what the shared posting core learned

X is the first network taken through everything a real account meets. What it surfaced went into
the shared core (`src/social/publish.ts`, `src/social/reconcile.ts`) first, as optional parts of an
`Account`, so LinkedIn and Facebook can adopt them without a change to the core.

- **Renewing the sign-in, one request at a time** (`accessTokenFor` in `src/x/publish.ts`). X's
  access token lasts two hours and its refresh token may be replaced on use. A request marks the
  renewal as started under a row lock held only for that short transaction, asks X with no lock
  and no transaction open, then stores the access token, refresh token and expiry in one statement.
  A second request waits, reads again and uses the stored token. Only `invalid_grant` means
  "connect again"; a network error or a server error is "try again" and leaves the connection alone.
- **X's own limits** (`resumeAt` in `src/tools/x.ts`). X reports three limits in headers: the
  15-minute window, the person's 24 hours and the app's 24 hours. Posting resumes at the LATEST
  reset among the limits that are used up (on a 429, `retry-after` counts too). That time is kept
  on the connection, and until it passes no post is claimed, so nothing is sent.
- **Why a post was refused** (`classify`). A kind the app can act on: rate limited, duplicate, not
  permitted, sign-in needed, invalid, other. It is read from the status, X's problem type and its
  numbered error codes, never from the words of a message. X's docs give no problem type for a
  repeated post, so "duplicate" is recognised only by the numbered code 187; without it the
  refusal is "other" and X's own words are shown.
- **Finding a post whose outcome is not known** (`reconcileXPost`). After "no clear answer" a
  durable workflow reads the sending account's own posts created since the attempt, after 1, 5
  and 30 minutes. The text is compared in the form X stores it (links become t.co addresses,
  `& < >` become entities). Exactly one match is certain and the post is marked posted with its
  link. A likeness (several matches, different punctuation, a cut-off copy) is shown for a person
  to confirm. Not found: it stays unconfirmed with a note. This only reads; it never sends and
  never makes a post sendable again.
- **A scheduled post that meets a limit** waits once more, until a minute after the time X gave
  (if that is within six hours), and is then tried once. A second limit ends it as missed, with
  the reason on the post.

Practice mode and the test client cover the same paths and never reach X.
