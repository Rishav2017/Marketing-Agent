import { expect, it } from "vitest";
import { safeNextPath, signInPath } from "./next-path";

it.each(["/", "/team", "/a/b?tab=1&x=%2F%2Fexample.com#part", "/%2F%2Fexample.com", "/sign-in-help"])(
  "keeps %s",
  (path) => {
    expect(safeNextPath(path)).toBe(path);
  },
);

it.each([
  null,
  "",
  "team",
  "https://example.com",
  "javascript:alert(1)",
  " /team",
  "//example.com",
  "///example.com",
  "/\\example.com",
  "\\\\example.com",
  "/\t/example.com",
  "/\n\\example.com",
  "/.//example.com",
  "/a/..//example.com",
  "/%2e//example.com",
  "/.\\/example.com",
  "/sign-in",
  "/sign-in?next=%2Fsign-in",
  "/x/../sign-up/",
])("refuses %j", (path) => {
  expect(safeNextPath(path)).toBe("/");
});

it("returns to the same page after signing in", () => {
  const link = new URL(signInPath("/a?b=1&c=2"), "http://localhost");
  expect(link.pathname).toBe("/sign-in");
  expect(safeNextPath(link.searchParams.get("next"))).toBe("/a?b=1&c=2");
  expect(signInPath("/")).toBe("/sign-in");
});
