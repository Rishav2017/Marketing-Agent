# Performance

Targets, from section 25 of the product brief: a page shows its content in under 2.5 seconds, common API
answers take under 500 ms at p95 (without outside AI and search calls), and no such call holds up
moving between pages.

## How to run it

Both parts need a local database whose name ends in `_e2e_test`, a Redis number other than 0 and
fake providers. `scripts/e2e_settings.py` refuses anything else. **`fill` erases the database, and
`api` erases the Redis number.** Filling takes 2 to 5 minutes and about 1.2 GB.

```sh
export REACH_ENVIRONMENT=test REACH_WEB_URL=http://localhost:3238
export REACH_DATABASE_URL=postgresql+psycopg://reach:reach@localhost:5432/reach_speed_e2e_test
export REACH_REDIS_URL=redis://localhost:6379/12
export REACH_TRUSTED_PROXIES="127.0.0.0/8,::1/128" REACH_EMAIL_FOLDER=/tmp/reach-speed-emails
uv run python scripts/performance.py fill
uv run python scripts/performance.py api --port 8238

cd frontend
E2E_DATABASE_URL=$REACH_DATABASE_URL E2E_REDIS_URL=$REACH_REDIS_URL E2E_BACKEND_PORT=8238 \
  E2E_FRONTEND_PORT=3238 npx playwright test -c playwright.performance.config.ts
```

Times are printed, not asserted, because they depend on the machine. The browser part does assert
that each page loads only its own code, that lists come in pages and that typing sends one request.

## Amounts, and why

The limits in `usage/plans.toml` decide what a customer can have after a year:

| Organizations | Members | Threads | Threads with two drafts | Searches saved |
| --- | --- | --- | --- | --- |
| 1 at every limit of Growth | 15 | 100,000 (200,000 findings) | 6,000 | 150 |
| 3 on Growth, a fifth of that | 8 | 20,000 | 1,200 | 60 |
| 10 on Starter | 3 | 5,000 | 300 | 30 |

Growth allows 10,000 AI analyses and 1,000 drafts a month, so about 100,000 scored threads and
6,000 threads with two drafts a year.

20 people work at once. That is more than a quarter of these 69 accounts, a third of them in the
largest organization. Each opens something, waits for all its requests, and reads for 2 to 8
seconds. A measurement lasts 90 seconds.

## Results, December 29, 2026

Apple M1, 8 processors, 16 GB, macOS. Postgres 17 and Redis ran in Docker with 2 processors and
2 GB, the server as one process, as in the Dockerfile, and the callers on the same Mac. The load
was 2 to 4. Every run was made twice, right after each other. The table has the worse p95.

| p95 in ms | One person, before | after | 20 people, before | after |
| --- | --- | --- | --- | --- |
| Analytics by keyword, a year | **543** | 205 | **820** | 473 |
| Analytics by keyword, 30 days | 385 | 83 | 446 | 152 |
| Analytics over time, a year | 127 | 124 | 362 | 357 |
| Analytics as a CSV file, a year | **800** | 459 | not measured | not measured |
| Overview | 73 | 71 | 218 | 188 |
| Opportunities by score | 52 | 53 | 104 | 95 |
| Reply, its workflow | 121 | 123 | 158 | 225 |
| List of replies | 167 | 170 | 244 | 249 |
| Discovery settings | 186 | 187 | 270 | 243 |
| All requests together | 379 | 180 | 144 | 169 |

Bold misses the target. After the change everything met it in these runs, by keyword for a year
only narrowly with 20 people (473 ms).

Pages in Chromium, production build, largest organization, 10 visits each, three runs:

| Page | First visit, middle | Slowest | Scripts |
| --- | --- | --- | --- |
| Overview | 350 ms | 853 ms | 456 kB |
| Opportunities | 262 ms | 356 ms | 433 kB |
| Reply Studio | 347 ms | 845 ms | 479 kB |
| Published Replies | 249 ms | 255 ms | 466 kB |
| Analytics | 244 ms | 250 ms | 452 kB |

With an AI job that never ends, moving between pages took 60 to 75 ms in the middle and 221 ms at
most. Later rounds show data that the app already had. After a page is shown, the menu fetches
other pages ahead.

**On a busy Mac the target is missed.** Other work ran beside earlier runs. At a load of 20 to 36,
before the change, nearly every request missed it with 20 people: 1,377 ms for all together, 10,593
ms by keyword for a year. After the change, three runs at loads of 4 to 14 gave by keyword for a
year 412, 613 and 1,061 ms, and in the last of them the overview and reply requests missed it too (up
to 856 ms). There is little room to spare on a machine this small.

## What was slow

- **By keyword.** Four queries each sorted all 200,000 findings of the organization, whatever the
  period, and a fifth read them all for the names. Now the index has the order that is needed
  (migration 0037), queries over replies look up only the threads of those replies, and names come
  from the saved searches. For a year, the query over all threads is still most of the time.
- **The CSV file** runs the same queries for all breakdowns inside one request. It is faster for the
  same reason, and limited to 30 an hour for each organization.
- **Finding names in AI answers** (background only) compared every match with every other. 50,000
  characters that repeat a name took 5.8 seconds of processor time and now take 0.03.

## Not measured

A real server and its network, a slow phone or connection, several server processes, more than 20
people, more than a year of data, real AI and search providers, and the worker under load.
