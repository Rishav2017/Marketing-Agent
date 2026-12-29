import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { PASSWORD } from "./e2e/people";

// The tests run the real backend and worker, always with fake providers, and a production build
// of the frontend. The database and Redis number named here are erased at every start. Change
// them and the ports to run several copies.
const backendPort = process.env.E2E_BACKEND_PORT ?? "8100";
const frontendPort = process.env.E2E_FRONTEND_PORT ?? "3100";
const databaseUrl =
  process.env.E2E_DATABASE_URL ?? "postgresql+psycopg://reach:reach@localhost:5432/reach_e2e_test";
const redisUrl = process.env.E2E_REDIS_URL ?? "redis://localhost:6379/11";

/**
 * Playwright stops what it started, but not when it is killed itself. This ends the command's
 * whole process group then too. Otherwise an old worker would take the jobs of the next run.
 */
function untilWeStop(command: string) {
  // It must not hold the output open, or Playwright does not notice when the command fails.
  const watch = `while kill -0 ${process.pid}; do sleep 1; done; kill -KILL 0`;
  return `(${watch}) >/dev/null 2>&1 & ${command}`;
}

const webUrl = `http://localhost:${frontendPort}`;
const backendUrl = `http://127.0.0.1:${backendPort}`;

export default defineConfig({
  testDir: "e2e",
  outputDir: "test-results",
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  timeout: 60_000, // several of them wait for background jobs
  expect: { timeout: 15_000 }, // a busy machine can need several seconds for one answer
  workers: 2, // more browsers slow each other down until sign-ups time out
  reporter: "list",
  use: {
    baseURL: webUrl,
    trace: "retain-on-failure",
    // Real browsers bring back earlier pages as they were, so signing out is tested with that.
    launchOptions: { ignoreDefaultArgs: ["--disable-back-forward-cache"] },
  },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: [
    {
      command: untilWeStop("uv run python scripts/e2e_backend.py"),
      cwd: "..",
      url: `${backendUrl}/ready`,
      timeout: 180_000,
      env: {
        PORT: backendPort,
        REACH_ENVIRONMENT: "test",
        REACH_DATABASE_URL: databaseUrl,
        REACH_REDIS_URL: redisUrl,
        REACH_WEB_URL: webUrl,
        REACH_PLANS_FILE: path.resolve("../scripts/e2e_plans.toml"),
        // The frontend passes on the address that each test makes up in e2e/test.ts.
        REACH_TRUSTED_PROXIES: "127.0.0.0/8,::1/128",
        // Read by e2e/emails.ts.
        REACH_EMAIL_FOLDER: path.resolve("test-results/emails"),
        E2E_WORKER_LOG: path.resolve("test-results/worker.log"),
        // For e2e/organizations.ts.
        E2E_DEMO_PASSWORD: PASSWORD,
      },
    },
    {
      command: untilWeStop(`npm run build && npm run start -- --port ${frontendPort}`),
      url: webUrl,
      env: { REACH_BACKEND_URL: backendUrl },
      timeout: 180_000,
    },
  ],
});
