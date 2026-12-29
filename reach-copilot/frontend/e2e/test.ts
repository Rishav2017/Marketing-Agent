import { randomInt } from "node:crypto";
import { test as base } from "@playwright/test";

/** Every test is a visitor with its own network address, so they do not share rate limits. */
export const test = base.extend({
  extraHTTPHeaders: async ({}, provide) => {
    await provide({ "X-Forwarded-For": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}` });
  },
});
