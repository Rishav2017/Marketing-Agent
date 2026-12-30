import { readFileSync } from "node:fs";
import type { AxeResults } from "axe-core";
import { expect, type Page } from "@playwright/test";

const axeSource = readFileSync("node_modules/axe-core/axe.min.js", "utf8");

/** Includes real color contrast, which the unit tests cannot measure. */
export async function expectAccessible(page: Page) {
  // After a click on a link, Next.js sets the title a moment after the page.
  await expect(page).toHaveTitle(/./);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme);
    // Colors fade when the theme changes. In a closed <details> they wait until it is opened.
    await page.evaluate(() => {
      const fading = document
        .getAnimations()
        .filter(({ effect }) => (effect as KeyframeEffect | null)?.target?.checkVisibility() ?? true);
      return Promise.allSettled(fading.map(({ finished }) => finished));
    });
    await page.evaluate(axeSource);
    const { violations } = await page.evaluate<AxeResults>(
      // New in WCAG 2.2, and off unless asked for.
      'axe.run({ rules: { "target-size": { enabled: true } } })',
    );
    expect(
      violations.map(({ id, nodes }) => `${theme} ${id}: ${nodes.map(({ html }) => html).join(" ")}`),
    ).toEqual([]);
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
}
