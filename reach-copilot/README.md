# Reach Copilot

Finds Reddit threads where people want a product like yours, scores them and drafts
helpful replies. An employee approves and posts every reply from their own account,
with a line saying who they work for.

See `docs/architecture.md` for how it is built and `docs/deployment.md` for running it on a server.

## Use it on any computer

With Docker and an API key of the AI you choose: see `run-anywhere/README.md`.

## Run it for development

    cd reach-copilot
    colima start                   # Mac only: starts the Docker engine
    docker-compose up -d --wait    # starts Postgres and Redis
    uv sync
    uv run alembic upgrade head    # updates the tables
    uv run uvicorn reach_copilot.main:app --reload

Then open http://127.0.0.1:8000/ready.

To look around with sample data, add the demo organization. It prints the accounts, one for each
role, and their password. Running it again only adds what is missing.

    uv run python -m reach_copilot.demo    # --password sets your own

Background work runs in two more terminals. The worker runs jobs; the scheduler sends the
daily and weekly ones. Stop either with Ctrl+C.

    uv run dramatiq --skip-logging reach_copilot.jobs.worker:setup --processes 1 --threads 4
    uv run python -m reach_copilot.jobs.scheduler

Restart the worker after changing code. `reach_copilot/jobs/job.py` shows how to add a job.

## Check it

Postgres and Redis must be running. Tests use their own `reach_test` database and Redis
database number 15. `TEST_REDIS_URL` changes the number; whatever it names is emptied.

    scripts/check.sh    # everything, in parallel
    uv run pytest       # tests only

## Frontend

Next.js app in `frontend/`. It needs Node 22.22.2 or later.

    cd frontend
    npm ci
    npm run dev          # http://localhost:3000
    npm run lint && npm run typecheck && npm test && npm run build

- `/api/*` is forwarded to `REACH_BACKEND_URL` (default `http://127.0.0.1:8000`), which is read
  when the server runs.
- To sign up locally, start the backend with `REACH_EMAIL_FOLDER=/tmp/reach-emails`. Emails are
  written there as files, with the links to open. Production refuses this setting.
- `npm run test:e2e` runs the browser tests against the real backend, its worker and a production
  build. It erases the `reach_e2e_test` database and Redis number 11; `playwright.config.ts` lists
  the variables that change them and the ports. Needs Chromium once: `npx playwright install chromium`.
- Design tokens are in `src/styles/tokens.css`, components in `src/components/ui/`.
  `/design` shows them all, on the development server only.
- Next.js and Base UI ship their docs in `node_modules/next/dist/docs/` and
  `node_modules/@base-ui/react/docs/`. Read those, as both change quickly.
