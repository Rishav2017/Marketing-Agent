import { expect, type Locator } from "@playwright/test";

/**
 * Waits until the page shows the result of a background job. Pages ask for news by themselves,
 * so a test needs neither a sleep nor a reload, and fails if the page does not notice.
 */
export async function expectJobResult(result: Locator) {
  await expect(result, "the job's result; the worker's log is test-results/worker.log").toBeVisible({
    timeout: 45_000,
  });
}
