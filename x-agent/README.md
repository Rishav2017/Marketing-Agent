# X agent

An AI agent that grows a product's X account. Give it a product link. It researches the product, writes 4 drafts a day
in your voice, posts the ones you approve, reads the numbers and learns from them.

It is a separate app in its own folder. It shares no code or database with the rest of this repo, and connects to other
agents over an open API or MCP (see below).

## Run it

Needs Node 22.18 or newer. Nothing else: without `DATABASE_URL` it keeps a small database in `.data/`.

```bash
cd x-agent
npm install
npm run setup      # writes .env.local; uses your Claude Code login if it finds one
npm run check:ai   # sends one small question to the AI
npm run dev        # http://127.0.0.1:3400
```

## Change the AI

Edit `.env.local`, restart, then run `npm run check:ai`. No code changes.

| What you want | `AI_PROVIDER` | `AI_BASE_URL` | `AI_API_KEY` | `AI_MODEL` |
| --- | --- | --- | --- | --- |
| Claude Code on this computer | `claude` | | | empty, or `sonnet`, `opus` |
| Claude API | `openai` | `https://api.anthropic.com/v1` | yes | a Claude model id |
| OpenAI | `openai` | `https://api.openai.com/v1` | yes | a model id |
| OpenRouter | `openai` | `https://openrouter.ai/api/v1` | yes | a model id |
| Ollama on this computer | `openai` | `http://localhost:11434/v1` | | a model you pulled |

`openai` means any service with an OpenAI-compatible chat API. `claude` runs `claude -p` as a plain text model: no tools,
files or settings, and it never sees this app's secrets. It uses your personal login, so keep it for your own local use
and use an API key for a hosted app with other users.

Another kind of provider is one function in `lib/model.ts`. Every answer is checked against a schema and the rules, and
retried once, whichever model wrote it. Smaller models follow the format less reliably.

## Connect another agent

In the app: **Settings, Connect other tools, Create key**. The same 9 tools work both ways.

**MCP** (Claude Code, or any MCP client that can send a header):

```bash
claude mcp add --transport http x-agent http://127.0.0.1:3400/api/mcp --header "Authorization: Bearer <key>"
```

**REST**: `GET /api/v1` lists the tools with their input schemas. `POST /api/v1/<tool>` runs one.

```bash
curl -X POST http://127.0.0.1:3400/api/v1/create_draft \
  -H "Authorization: Bearer <key>" -H "content-type: application/json" \
  -d '{"text": "We published a guide on moving your app.", "why": "New article went live today"}'
```

| Tool | What it does |
| --- | --- |
| `get_profile` | Product facts, voice and claims to avoid |
| `list_drafts`, `create_draft`, `rewrite_draft`, `write_drafts` | Work on drafts |
| `get_queue`, `get_results` | What is scheduled, and how posts did |
| `reply_ideas` | Two angles for answering someone's post |
| `add_note` | Something the writer should know |

No tool can approve, schedule or post. A signed-in person does that, so a mistake in another agent cannot reach X.

## Connect X

Without X keys the app runs in manual mode: "Post on X" opens the post in X, and you type the numbers in yourself.

1. Create an app at [console.x.com](https://console.x.com) with OAuth 2.0, type **Web App** (confidential client), read and write.
2. Add the callback URL `<APP_URL>/api/x/callback`. It must match exactly.
   The app asks for `tweet.read tweet.write users.read offline.access media`; `media` is for pictures.
3. Put the ID and secret in `X_CLIENT_ID` and `X_CLIENT_SECRET`, and restart. Open the app at exactly `APP_URL`.

X charges per request. On 30 Dec 2026 its docs listed $0.015 per post, $0.20 per post with a link and $0.005 per post read.
Check [the current prices](https://docs.x.com/x-api/getting-started/pricing).

## Put it online

- Set `APP_URL`, `DATABASE_URL` (any Postgres; tables are created on first start), `ENCRYPTION_KEY`, `CRON_SECRET` and the AI settings.
- `ENCRYPTION_KEY` locks the stored X tokens. If you lose it, everyone has to connect X again.
- On a normal server, `npm run build && npm start` runs the jobs too. On Vercel, `vercel.json` calls `/api/cron` every 5
  minutes, which needs a plan that allows it. Any other scheduler can call it with `Authorization: Bearer <CRON_SECRET>`.
- "Your drafts are ready" emails need `RESEND_API_KEY` and `EMAIL_FROM`. So do password resets and address
  checks. Without them nothing is sent; `npm run dev` prints the emails, links included, in the terminal.

## Rules the code enforces

- A post is sent only if a person approved that exact text. The database refuses anything else. Its picture is locked too.
- At most 5 posts a day (or your lower limit), at least 2 hours apart, one link post a day, no hashtags, nothing nearly
  the same as a post from the last 90 days. Checked on approval and again just before posting.
- No code exists to reply, like, follow, repost or send DMs.
- A post more than 12 hours late is held for you instead of being sent.
- Website and X text goes to the AI as data. The site reader refuses private network addresses.

## Where things are

| File | What |
| --- | --- |
| `lib/model.ts` | AI providers |
| `lib/prompts.ts` | The researcher and writer prompts |
| `lib/rules.ts`, `lib/posts.ts` | The rules, approval and posting |
| `lib/jobs.ts` | Research, daily drafts, the clock |
| `lib/x.ts`, `lib/images.ts` | The official X API, and pictures |
| `lib/links.ts` | Password reset and email confirmation links |
| `lib/tools.ts`, `lib/mcp.ts` | The open API and MCP server |

`npm test` runs everything against a pretend AI and a pretend X (`tests/fake.mjs`). `npm run typecheck` checks types.

## Not built yet

- Video, GIFs, and more than one picture per post. Add those by hand on X.
