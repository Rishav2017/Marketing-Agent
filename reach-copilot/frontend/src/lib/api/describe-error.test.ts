import { expect, it } from "vitest";
import { ApiError } from "./client";
import { describeError } from "./describe-error";

it.each([
  [null, "a few minutes"],
  [0, "a few minutes"],
  [1, "a second"],
  [59, "59 seconds"],
  [60, "a minute"],
  [61, "2 minutes"],
  [3600, "an hour"],
  [7200, "2 hours"],
])("turns a wait of %s seconds into words", (retryAfterSeconds, words) => {
  const error = new ApiError({ code: "slow_down", message: "", status: 429, retryAfterSeconds });
  expect(describeError(error)).toBe(`Too many attempts. Try again in ${words}.`);
});

it("uses the backend's message when it has nothing better to say", () => {
  expect(describeError(new ApiError({ code: "x", message: "No", status: 400 }))).toBe("No.");
});
