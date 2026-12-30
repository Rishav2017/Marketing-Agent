import axe from "axe-core";
import { expect } from "vitest";

/** jsdom does not paint, so contrast is checked from the tokens in tokens.test.ts instead. */
export async function expectNoAccessibilityProblems(root: Element = document.body) {
  const { violations } = await axe.run(root, {
    rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
  });
  expect(violations.map(({ id, nodes }) => `${id}: ${nodes.map((n) => n.html).join(" ")}`)).toEqual([]);
}
