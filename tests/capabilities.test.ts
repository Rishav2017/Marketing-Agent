import { describe, expect, it } from "vitest";
import { z } from "zod";
import { capabilities, getCapability } from "@/src/capabilities";
import { assertCapabilities, CONTRACT_VERSION, validateCapability, type Capability } from "@/src/capability";

const valid: Capability<{ topic: string }> = {
  contractVersion: CONTRACT_VERSION,
  id: "example-agent",
  title: "Example",
  summary: "An example.",
  inputSchema: z.object({ topic: z.string() }),
  requiredTools: ["model"],
  requiredScopes: [],
  entity: "runs",
  statusPath: (id) => `/runs/${id}`,
  createAndStart: async () => ({ id: "x", statusPath: "/runs/x" }),
};

describe("registered capabilities", () => {
  it("has every agent", () => {
    expect(capabilities.map((c) => c.id).sort()).toEqual(["ads-plan", "facebook-posts", "linkedin-posts", "meta-ads-plan", "reddit-threads", "seo-article", "seo-audit", "seo-domain", "seo-positions", "x-posts"]);
  });

  it.each(capabilities.map((c) => [c.id, c] as const))("%s conforms to the contract", (_id, capability) => {
    expect(validateCapability(capability)).toEqual([]);
  });

  it("the registry as a whole is valid, with unique ids", () => {
    expect(() => assertCapabilities(capabilities)).not.toThrow();
  });

  it("looks a capability up by id and refuses an unknown one", () => {
    expect(getCapability("seo-audit").entity).toBe("audits");
    expect(() => getCapability("nope")).toThrow(/unknown capability/);
  });
});

describe("existing inputs behave as before", () => {
  it("seo-article accepts a topic and keyword, and defaults competitors to none", () => {
    const parsed = getCapability("seo-article").inputSchema.safeParse({ topic: "A topic", keyword: "kw" });
    expect(parsed.success && parsed.data).toEqual({ topic: "A topic", keyword: "kw", competitors: [] });
    expect(getCapability("seo-article").inputSchema.safeParse({ topic: "A topic" }).success).toBe(false);
  });

  it("seo-audit turns a URL into a clean domain and rejects what is not one", () => {
    const { inputSchema } = getCapability("seo-audit");
    expect(inputSchema.parse({ domain: " https://www.Example.com/pricing?x=1 " })).toEqual({ domain: "example.com" });
    expect(inputSchema.parse({ domain: "rapidnative.com" })).toEqual({ domain: "rapidnative.com" });
    for (const bad of ["", "   ", "localhost", "not a domain", "http://"]) {
      expect(inputSchema.safeParse({ domain: bad }).success, bad).toBe(false);
    }
  });
});

describe("validator", () => {
  it("accepts a conforming capability", () => {
    expect(validateCapability(valid)).toEqual([]);
  });

  it.each([
    ["an id that is not kebab-case", { id: "SeoArticle" }, /kebab-case/],
    ["a missing input schema", { inputSchema: undefined }, /inputSchema/],
    ["a tool that Deps does not have", { requiredTools: ["model", "mailer"] }, /"mailer" is not a Deps tool/],
    ["db listed as a tool", { requiredTools: ["db"] }, /"db" is not a Deps tool/],
    ["a missing status path", { statusPath: undefined }, /statusPath/],
    ["a status path without the id", { statusPath: () => "/runs" }, /contains the id/],
    ["an unknown table", { entity: "posts" }, /entity/],
    ["a missing createAndStart", { createAndStart: undefined }, /createAndStart/],
    ["another contract version", { contractVersion: 99 }, /contractVersion/],
    ["scopes that are not a list", { requiredScopes: undefined }, /requiredScopes/],
  ])("rejects %s", (_name, change, message) => {
    expect(validateCapability({ ...valid, ...change }).join("\n")).toMatch(message);
  });

  it("rejects a registry with the same id twice", () => {
    expect(() => assertCapabilities([valid, valid])).toThrow(/registered twice/);
  });
});
