# Own-subreddit app

`subreddit-app/` is an app for Reddit's Developer Platform (Devvit). A moderator installs it in the
organization's own subreddit. It answers questions with words a person approved, and leaves all
others to the moderators. Nothing of it has been uploaded, published or installed.

## How it works
1. In Reach Copilot, an owner or admin states which subreddit the organization moderates, writes
   answers and approves each one. Changing a word ends its approval.
2. They copy the approved answers. A moderator pastes them into the app, reads them and accepts.
3. The app compares new posts with the approved questions, by words and without AI. Comments count
   only when they call the app by name. A close match gets the approved answer, word for word.
4. Everything else goes on a list for the moderators, inside the app.

The two sides are not connected. After changing answers, copy them again. Turning the module off
in Reach Copilot does not stop an installed app: a moderator pauses it from the subreddit's menu.

`subreddit-app/test/answers.example.json` fixes the format between them; both test suites read it.

## Blocked by Reddit's rules
| Wanted | Rule | Instead |
|---|---|---|
| The app asks our server for a match | Personal domains "will not be approved" for HTTP requests. Exceptions need a request with a detailed justification | Matching happens inside the app; HTTP is switched off |
| A token for the app | Only of use with the connection above. Secrets are also shared by all installations of an app, so one per organization is not possible that way | None needed |
| Conversation logs and an emergency pause on our server | They need the connection. The way in, External Endpoints, is a limited-access feature | Both are in the app, for moderators |
| Matching by meaning with our embeddings | Only OpenAI and Google Gemini are allowed as AI services | Word comparison, with other phrasings entered by a person |
| Links to the company's site in answers | Sending people outside Reddit needs permission during app review | Links are refused |

To connect them after all, someone must ask Reddit for an exception for our domain.

## What the rules say
Read on 2026-12-28 in the official documentation's source, https://github.com/reddit/devvit-docs
at commit `48e02fc` (22 December 2026). The same pages are on https://developers.reddit.com/docs.

**Answering posts and comments** (`docs/devvit_rules.md`, `docs/capabilities/server/triggers.mdx`)
- We found no rule against an app that answers by itself with its own account. Apps must be honest
  about what they are, must not spam, and must not act for a user without a clear manual action.
- One event can arrive twice, and an app must not react to itself.
- People must be able to report problems with the app.

**AI** (`docs/devvit_rules.md`, `docs/capabilities/server/http-fetch-policy.md`)
- Only OpenAI and Google Gemini, after approval. Reddit data may not train models. We use no AI.

**Requests to other servers** (`docs/capabilities/server/http-fetch.mdx`, `http-fetch-policy.md`)
- Each exact domain needs approval, plus our own terms and privacy policy. Documented public APIs
  can be approved, a few cloud hosts by exception, personal domains not.

**Storage and deletion** (`docs/devvit_rules.md`, `docs/capabilities/server/redis.mdx`)
- What a person deletes must go from the app too, also when anonymized. Ids and times may stay.
  Reddit advises deleting user data within 30 days.
- The app stores no text and no names, only ids, for 30 days, and removes an entry when its post or
  comment is deleted.

**Review and publishing** (`docs/guides/launch/launch-guide.md`, `docs/devvit_rules.md`)
- Every version is reviewed, usually within days to a week. A clear README is required.
- A published app is unlisted at first. Other communities can install it after `--public`, or
  through an allowlist of up to 100 subreddits that Reddit switches on per app.
- Reddit's name and logo may not be used. Apps must not promote business in restricted fields,
  such as health, finance, gambling or alcohol.

## Before publishing
- A person must read the terms that the rules point to: Developer Terms, Developer Data Protection
  Addendum, Data API Terms and Reddit Rules. They are on other sites and were not read here.
- A person must accept them with a developer account, choose the final app name in `devvit.json`,
  try the app in a test subreddit and submit it.
- Ask Reddit whether answering new posts unasked is welcome. The rules do not say so directly.
