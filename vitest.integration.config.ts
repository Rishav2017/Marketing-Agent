import path from "node:path";
import { workflow } from "@workflow/vitest";
import { defineConfig } from "vitest/config";

// Runs the real durable runtime in-process (hooks, suspension, step replay).
export default defineConfig({
  plugins: [workflow()],
  resolve: { alias: { "@": path.resolve(__dirname) } },
  test: { include: ["tests/**/*.integration.test.ts"], testTimeout: 60_000 },
});
