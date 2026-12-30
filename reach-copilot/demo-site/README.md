# The public demo

https://reach-copilot-demo.vercel.app shows Reach Copilot with made-up data. `build.sh` sets
`NEXT_PUBLIC_DEMO_SITE=1` for its pages: that replaces the sign-up buttons on the first page and adds
a demo bar to every page. The product is built without it and shows neither.

## How it differs from the product

- Nobody signs up or types a password. A button opens the demo as its owner, and the bar at the top
  switches to the publisher, because only the person whose Reddit account it is may post a reply.
- The AI and websites are stand-ins from `scripts/e2e_ai.py` and `scripts/e2e_website.py`. A scan
  finds the few made-up threads in `demo-site/search.py`, and nothing new the second time. It refuses to start with real keys or as a production server.
- There is no worker. A job runs inside the request that asks for it, and nothing runs on schedule.
- Redis is kept in memory, so rate limits and caches are separate for each server and soon forgotten.
- Accounts, invitations, members, research tools, file uploads, data exports, new search queries, and renaming or
  deleting the organization are off. A scan has to finish within one request of 60 seconds.
- Hourly limits are 5 times as generous, because all visitors share one organization.
- Everyone with the link shares the same data. "Open thread" leads to Reddit addresses that do not
  exist, because the threads are made up.

## Two Vercel projects and one Neon database

`reach-copilot-demo` serves the pages and forwards `/api` to `reach-copilot-demo-api`. The database
belongs to the second. Its settings are `REACH_DATABASE_URL` (the direct address, not the pooled
one), `REACH_SESSION_SECRET` (a private one), `REACH_WEB_URL`, `REACH_KNOWLEDGE_MAX_MEGABYTES=5` and
`REACH_KNOWLEDGE_MAX_SOURCES=50`. The first has only `REACH_BACKEND_URL`.

## Build and deploy

    demo-site/build.sh ~/reach-demo
    cd ~/reach-demo/api && npx vercel link --project reach-copilot-demo-api   # once
    cd ~/reach-demo/web && npx vercel link --project reach-copilot-demo       # once
    npx vercel deploy --prod                                                  # in each folder

A change of the tables also needs a reset.

## Reset and check

    demo-site/reset.sh ~/reach-demo      # fresh data dated from today, with a gap of about a second
    python3 demo-site/check.py https://reach-copilot-demo.vercel.app

Reset it before showing it to someone: the dates get old, and visitors leave their changes behind.
The check needs fresh data and changes it a little, so reset again after it. The reset signs everyone out.
