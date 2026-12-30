// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sidebarScript } from "@/components/shell/sidebar-script";
import { linkTokenScript } from "@/lib/auth/link-token-script";
import { themeScript } from "@/lib/theme-script";
import { contentPolicy, proxy } from "./proxy";

afterEach(() => vi.unstubAllEnvs());

const ask = (path: string) => proxy(new NextRequest(`https://app.example.com${path}`));

describe("requests to /api", () => {
  it("go to the address set when the server runs", () => {
    vi.stubEnv("REACH_BACKEND_URL", "http://web:8000/");
    expect(ask("/api/v1/things?q=a%20b").headers.get("x-middleware-rewrite")).toBe(
      "http://web:8000/api/v1/things?q=a%20b",
    );
  });

  it.each(["/api/../../health", "/api//evil.example/x", "/api/@evil.example"])(
    "cannot choose another server: %s",
    (path) => {
      vi.stubEnv("REACH_BACKEND_URL", "http://web:8000");
      const target = ask(path).headers.get("x-middleware-rewrite");
      if (target) expect(new URL(target).origin).toBe("http://web:8000");
    },
  );
});

describe("pages", () => {
  it("get a policy with a new nonce each time, which Next.js receives too", () => {
    const [first, second] = [ask("/sign-in"), ask("/sign-in")];
    const policy = first.headers.get("content-security-policy");
    expect(policy).toMatch(/script-src 'self' 'nonce-[^']{20,}'( 'sha256-[^']+')+;/);
    expect(first.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
    expect(second.headers.get("content-security-policy")).not.toBe(policy);
  });

  it("allow each script in the page head by its hash, and no others", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    const inHead = [...layout.matchAll(/<script dangerouslySetInnerHTML=\{\{ __html: (\w+) \}\}/g)];
    expect(inHead.map((match) => match[1]).sort()).toEqual([
      "linkTokenScript",
      "sidebarScript",
      "themeScript",
    ]);
    const hashes = [linkTokenScript, sidebarScript, themeScript].map(
      (script) => `sha256-${createHash("sha256").update(script).digest("base64")}`,
    );
    const allowed = contentPolicy("n").match(/sha256-[^']+/g);
    expect(allowed?.sort()).toEqual(hashes.sort());
  });

  it("never allow other inline scripts or eval", () => {
    const scripts = contentPolicy("n").split("; ").find((rule) => rule.startsWith("script-src"));
    expect(scripts).not.toContain("unsafe");
  });
});
