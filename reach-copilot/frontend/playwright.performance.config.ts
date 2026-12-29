import { defineConfig, devices } from "@playwright/test";
import browserTests from "./playwright.config";

// Measures pages against the database that `scripts/performance.py fill` made, with the same
// settings as the browser tests. No worker runs, so every AI job waits forever.
// docs/performance.md says how to use it.
const [backend, frontend] = browserTests.webServer as { command: string; env: object }[];

export default defineConfig({
  ...browserTests,
  testDir: "performance",
  testMatch: "*.perf.ts",
  timeout: 180_000,
  workers: 1,
  use: { ...browserTests.use, trace: "off", actionTimeout: 15_000 },
  projects: [{ name: "chromium", use: devices["Desktop Chrome"] }],
  webServer: [
    {
      ...backend,
      command: backend.command.replace(
        "scripts/e2e_backend.py",
        `scripts/performance.py serve --port ${process.env.E2E_BACKEND_PORT ?? "8100"}`,
      ),
      env: { ...backend.env, REACH_PLANS_FILE: "src/reach_copilot/usage/plans.toml" },
    },
    frontend,
  ] as typeof browserTests.webServer,
});
