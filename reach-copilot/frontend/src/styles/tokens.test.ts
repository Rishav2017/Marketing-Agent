import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/styles/tokens.css", "utf8");
const [lightCss, darkCss] = css.split('[data-theme="dark"]');

function readColors(block: string) {
  return Object.fromEntries(
    [...block.matchAll(/--color-([\w-]+): (#[0-9a-f]{6});/g)].map(([, name, hex]) => [name, hex]),
  );
}

const light = readColors(lightCss);
const themes = { light, dark: { ...light, ...readColors(darkCss) } };

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(first: string, second: string) {
  const [low, high] = [luminance(first), luminance(second)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

const backgrounds = ["canvas", "surface", "raised", "hover", "pressed"];
const restingBackgrounds = ["canvas", "surface", "raised"];

const textPairs = [
  ...backgrounds.flatMap((background) => [
    ["ink", background],
    ["muted", background],
  ]),
  ...[...restingBackgrounds, "hover", "pressed"].map((background) => ["danger-ink", background]),
  ...restingBackgrounds.map((background) => ["accent-ink", background]),
  ["on-accent", "accent"],
  ["on-accent", "accent-hover"],
  ["on-accent", "accent-pressed"],
  ["on-danger", "danger"],
  ["on-danger", "danger-hover"],
  ["on-danger", "danger-pressed"],
  ["accent-ink", "accent-soft"],
  ["success-ink", "success-soft"],
  ["warning-ink", "warning-soft"],
  ["danger-ink", "danger-soft"],
  ["canvas", "ink"],
];

const shapePairs = restingBackgrounds.flatMap((background) =>
  [
    "control",
    "accent",
    "focus",
    "danger",
    "success-ink",
    "series-1",
    "series-2",
    "series-3",
    "series-4",
  ].map((shape) => [shape, background]),
);

describe.each(Object.entries(themes))("%s theme contrast (WCAG 2.2 AA)", (_, colors) => {
  it.each(textPairs)("%s text on %s is at least 4.5:1", (text, background) => {
    expect(contrast(colors[text], colors[background])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(shapePairs)("%s shapes on %s are at least 3:1", (shape, background) => {
    expect(contrast(colors[shape], colors[background])).toBeGreaterThanOrEqual(3);
  });
});

it("redefines every color for the dark theme", () => {
  const names = (block: string) => [...block.matchAll(/--color-([\w-]+): #/g)].map(([, n]) => n);
  expect(names(darkCss).sort()).toEqual(names(lightCss).sort());
});
