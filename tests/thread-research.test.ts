import { describe, expect, it } from "vitest";
import { redditThreads } from "@/src/capabilities/reddit-threads";
import { setDeps } from "@/src/deps";
import { RedditProfile, saveProfile } from "@/src/reddit/profile";
import { beginScan, countThreads, finishScan, FRESH_UNAVAILABLE, MAX_SCORED, runSearch, scoreNext } from "@/src/reddit/run";
import { buildSearches, readQuery } from "@/src/reddit/searches";
import { isListed } from "@/src/research/admins";
import { loadConnection, saveAccess, saveTool, tokenFor } from "@/src/research/connection";
import { checkAddress, type Fetch } from "@/src/research/http";
import { argumentsFor, chooseSearch, readMoment, readResults } from "@/src/research/matching";
import { McpClient, SignInNeeded, type Tool } from "@/src/research/mcp";
import { begin, finish, SignInFailed } from "@/src/research/signin";
import {
  createCustomThreadResearch,
  createMcpThreadResearch,
  createNoThreadResearch,
  createStubThreadResearch,
  type ThreadResearch,
} from "@/src/tools/thread-research";
import { createTestDeps, ORG } from "./helpers";

const KEY = Buffer.alloc(32, 7).toString("base64");
const ADDRESS = "https://tool.example/mcp";
const ISSUER = "https://login.example";
const NOW = new Date("2026-12-29T12:00:00Z");
const tool = (name: string, properties: Record<string, unknown> = {}, extra: Partial<Tool> = {}): Tool => ({
  name,
  description: "",
  inputSchema: { type: "object", properties },
  annotations: {},
  ...extra,
});

/**
 * A stand-in for a research tool and its sign-in service, shaped like Dialog's:
 * one general tool hides the search, and tokens come from OAuth with PKCE.
 */
function fakeTool(opts: { open?: boolean; sse?: boolean; refuseRefresh?: boolean; tools?: unknown[]; answer?: unknown; issuer?: string } = {}) {
  const state = { valid: new Set(["key-1"]), refreshes: 0, calls: [] as { name: string; arguments: unknown }[], requests: [] as string[], seen: [] as string[] };
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const answer =
    opts.answer ??
    ({
      success: true,
      data: {
        results: [
          { title: "Which CRM for a team of five?", permalink: "/r/smallbusiness/comments/abc123/which_crm/", selftext: "Thanks u/helper_one, we need something simple.", author: "secret_author", created_utc: NOW.getTime() / 1000 - 3600 },
          { title: "Same thread again", url: "https://old.reddit.com/r/smallbusiness/comments/abc123/which_crm/", author: "secret_author" },
          { title: "A subreddit, not a thread", url: "https://www.reddit.com/r/smallbusiness/" },
          { title: "Not Reddit", url: "https://example.com/r/x/comments/zzz/" },
          { title: "Second thread", url: "https://www.reddit.com/r/saas/comments/def456/second/", created_at: "2026-12-27T08:00:00Z", author: { name: "another_author" } },
        ],
      },
    } as unknown);

  const fetcher: Fetch = async (input, init) => {
    const url = new URL(String(input));
    state.requests.push(`${init?.method} ${url.origin}${url.pathname}`);
    const headers = new Headers(init?.headers);
    if (url.origin === new URL(ADDRESS).origin && url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      return json({ resource: ADDRESS, authorization_servers: [ISSUER] });
    }
    if (url.origin === ISSUER && url.pathname === "/.well-known/oauth-authorization-server") {
      return json({
        issuer: opts.issuer ?? ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        registration_endpoint: `${ISSUER}/register`,
        scopes_supported: ["openid", "offline_access", "email"],
      });
    }
    if (url.origin === ISSUER && url.pathname === "/register") return json({ client_id: "client-1" }, 201);
    if (url.origin === ISSUER && url.pathname === "/token") {
      const form = new URLSearchParams(String(init?.body));
      state.seen.push(form.get("grant_type") ?? "");
      if (form.get("grant_type") === "refresh_token") {
        if (opts.refuseRefresh || form.get("refresh_token") !== `refresh-${state.refreshes}`) return json({ error: "invalid_grant" }, 400);
        state.refreshes++;
      } else if (form.get("code") !== "one-time-code" || !form.get("code_verifier")) {
        return json({ error: "invalid_grant" }, 400);
      }
      const token = `token-${state.refreshes}`;
      state.valid = new Set([token]);
      return json({ access_token: token, refresh_token: `refresh-${state.refreshes}`, expires_in: 3600 });
    }
    if (url.href !== ADDRESS) return json({}, 404);

    const token = headers.get("authorization")?.replace("Bearer ", "");
    if (!opts.open && !(token && state.valid.has(token))) {
      return json({}, 401, { "www-authenticate": `Bearer resource_metadata="https://tool.example/.well-known/oauth-protected-resource/mcp"` });
    }
    const message = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: { name: string; arguments: unknown } };
    let result: unknown = {};
    if (message.method === "initialize") result = { protocolVersion: "2025-06-18", serverInfo: { name: "fake" } };
    if (message.method === "tools/list") {
      result = { tools: opts.tools ?? [{ name: "discover_operations", inputSchema: {} }, { name: "execute_operation", inputSchema: {} }, { name: "create_post", inputSchema: {} }] };
    }
    if (message.method === "tools/call") {
      state.calls.push(message.params!);
      result = { content: [{ type: "text", text: JSON.stringify(answer) }] };
    }
    const body = { jsonrpc: "2.0", id: message.id, result };
    if (opts.sse) {
      return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { headers: { "content-type": "text/event-stream", "mcp-session-id": "s1" } });
    }
    return json(body, 200, { "mcp-session-id": "s1" });
  };
  return { fetcher, state };
}

describe("choosing and calling a tool's search", () => {
  it("uses Dialog's general tool when the server has it, and never a tool that writes", () => {
    const call = chooseSearch([tool("discover_operations"), tool("execute_operation"), tool("create_post", { query: {} })]);
    expect(call?.tool).toBe("execute_operation");
    expect(argumentsFor(call!, { terms: "best crm", subreddit: "saas", period: "week", limit: 25 })).toEqual({
      operation_id: "search_subreddit",
      parameters: { subreddit_name: "saas", query: "best crm", sort: "relevance", time_filter: "week", limit: 25 },
    });
    expect(argumentsFor(call!, { terms: "x", subreddit: null, period: "day", limit: 5 })).toMatchObject({ parameters: { subreddit_name: "all", time_filter: "day" } });
  });

  it("works out an ordinary search tool from what it says about itself", () => {
    const search = tool("search_reddit", { query: { type: "string" }, subreddit: { type: "string" }, time_filter: { enum: ["day", "week", "month", "all"] }, limit: { type: "integer" } });
    const call = chooseSearch([tool("get_user_comments", { query: {} }), search, tool("web_search", { q: {} })]);
    expect(call).toMatchObject({ tool: "search_reddit", query: "query", community: "subreddit", period: "time_filter", limit: "limit" });
    expect(argumentsFor(call!, { terms: "crm", subreddit: null, period: "week", limit: 10 })).toEqual({ query: "crm", subreddit: "all", time_filter: "week", limit: 10 });

    const web = chooseSearch([tool("web_search", { q: { type: "string" } })]);
    expect(argumentsFor(web!, { terms: "crm", subreddit: "saas", period: "week", limit: 10 })).toEqual({ q: "site:reddit.com/r/saas crm" });
  });

  it.each([
    ["its name says it writes", tool("search_and_delete", { query: {} })],
    ["it says it is destructive", tool("search_reddit", { query: {} }, { annotations: { destructiveHint: true } })],
    ["it says it is not read-only", tool("search_reddit", { query: {} }, { annotations: { readOnlyHint: false } })],
    ["it is not a search", tool("list_reddit", { query: {} })],
    ["it needs an input we cannot fill", tool("search_reddit", { query: {}, api_key: {} }, { inputSchema: { properties: { query: {}, api_key: {} }, required: ["query", "api_key"] } })],
  ])("refuses a tool when %s", (_why, t) => {
    expect(chooseSearch([t])).toBeNull();
  });

  it("keeps only Reddit threads, once each, and drops authors", () => {
    const answer = [{ results: [
      { title: "A", permalink: "/r/aa/comments/a1/x/", author: "someone", selftext: "body", created_utc: 1798545600 },
      { title: "A again", url: "https://www.reddit.com/r/aa/comments/a1/x/" },
      { title: "B", url: "https://example.com/r/aa/comments/b1/" },
      { nested: { deep: [{ headline: "C", link: "https://www.reddit.com/r/cc/comments/c1/y/", date: "2026-12-20" }] } },
    ] }, "Title: D\nhttps://www.reddit.com/r/dd/comments/d1/z/. and [E](https://www.reddit.com/r/ee/comments/e1/w/)"];
    const found = readResults(answer, 25);
    expect(found.map((f) => [f.title, f.url])).toEqual([
      ["A", "https://www.reddit.com/r/aa/comments/a1/x/"],
      ["C", "https://www.reddit.com/r/cc/comments/c1/y/"],
      ["D", "https://www.reddit.com/r/dd/comments/d1/z/"],
      ["E", "https://www.reddit.com/r/ee/comments/e1/w/"],
    ]);
    expect(JSON.stringify(found)).not.toContain("someone");
    expect(found[0].postedAt?.toISOString()).toBe("2026-12-29T12:00:00.000Z");
    expect(found[1].postedAt?.toISOString()).toBe("2026-12-20T00:00:00.000Z");
    expect(readResults(answer, 2)).toHaveLength(2);
  });

  it("reads dates in the usual forms and refuses nonsense", () => {
    expect(readMoment(1798545600)?.toISOString()).toBe("2026-12-29T12:00:00.000Z");
    expect(readMoment("1798545600.0")?.toISOString()).toBe("2026-12-29T12:00:00.000Z");
    expect(readMoment("2026-12-29 12:00:00")?.toISOString()).toBe("2026-12-29T12:00:00.000Z");
    expect(readMoment("2026-12-29T14:00:00+02:00")?.toISOString()).toBe("2026-12-29T12:00:00.000Z");
    for (const bad of ["yesterday", "", null, {}, 12, "99999999999999"]) expect(readMoment(bad), String(bad)).toBeNull();
  });

  it("turns a Google search into words for Reddit's own search", () => {
    expect(readQuery("best shared inbox reddit")).toEqual({ subreddit: null, terms: "best shared inbox" });
    expect(readQuery("Front vs")).toEqual({ subreddit: null, terms: "Front vs" });
    expect(readQuery('site:reddit.com/r/SaaS (crm OR "sales tool")')).toEqual({ subreddit: "saas", terms: 'crm OR "sales tool"' });
  });
});

describe("addresses", () => {
  it("accepts https only, and nothing with a password in it", () => {
    expect(checkAddress("https://mcp.dialog.tools/mcp").href).toBe("https://mcp.dialog.tools/mcp");
    expect(checkAddress("http://localhost:8080/mcp").hostname).toBe("localhost"); // this machine only, outside production
    for (const bad of ["http://tool.example/mcp", "ftp://tool.example", "https://user:pw@tool.example/mcp", "not a url", "file:///etc/passwd"]) {
      expect(() => checkAddress(bad), bad).toThrow();
    }
  });
  it("knows who is an admin", () => {
    expect(isListed("Admin@Markie.dev ", "ops@markie.dev, admin@markie.dev")).toBe(true);
    expect(isListed("someone@else.dev", "ops@markie.dev,admin@markie.dev")).toBe(false);
    expect(isListed("", "")).toBe(false);
    expect(isListed("anyone@x.dev", "")).toBe(false);
  });
});

describe("the MCP client", () => {
  it("talks to a server that answers with plain JSON or with an event stream", async () => {
    for (const sse of [false, true]) {
      const { fetcher, state } = fakeTool({ open: true, sse });
      const client = new McpClient(ADDRESS, () => null, fetcher);
      await client.start(1000);
      expect((await client.tools(1000)).map((t) => t.name)).toContain("execute_operation");
      const answer = await client.call("execute_operation", { operation_id: "search_subreddit" }, 1000);
      expect(answer).toHaveLength(1);
      expect(state.calls[0].name).toBe("execute_operation");
    }
  });
  it("says a sign-in is needed, with the server's own hint", async () => {
    const { fetcher } = fakeTool();
    const err = await new McpClient(ADDRESS, () => null, fetcher).start(1000).catch((e) => e);
    expect(err).toBeInstanceOf(SignInNeeded);
    expect((err as SignInNeeded).challenge).toContain("resource_metadata=");
  });
});

describe("signing in", () => {
  it("sends the admin to the tool's own page with PKCE, then swaps the code for a token", async () => {
    const { fetcher, state } = fakeTool();
    const { url, pending } = await begin(ADDRESS, "", "https://markie.example/connect/research-tool/callback", "admin@markie.dev", fetcher);
    const page = new URL(url);
    expect(page.origin + page.pathname).toBe(`${ISSUER}/authorize`);
    expect(page.searchParams.get("code_challenge_method")).toBe("S256");
    expect(page.searchParams.get("state")).toBe(pending.state);
    expect(page.searchParams.get("resource")).toBe(ADDRESS);
    // Only what keeps us signed in: never the person's email.
    expect(page.searchParams.get("scope")).toBe("openid offline_access");
    expect(url).not.toContain(pending.verifier);

    const access = await finish(pending, "one-time-code", fetcher);
    expect(access).toMatchObject({ token: "token-0", refreshToken: "refresh-0", clientId: "client-1" });
    expect(state.seen).toEqual(["authorization_code"]);
    await expect(finish(pending, "wrong-code", fetcher)).rejects.toBeInstanceOf(SignInFailed);
  });
  it("refuses a sign-in service that is not the one the tool named", async () => {
    const { fetcher } = fakeTool({ issuer: "https://evil.example" });
    await expect(begin(ADDRESS, "", "https://markie.example/cb", "a@b.c", fetcher)).rejects.toBeInstanceOf(SignInFailed);
  });
});

async function connected(opts: Parameters<typeof fakeTool>[0] = {}) {
  const t = await createTestDeps();
  const fake = fakeTool(opts);
  await saveTool(t.db, KEY, { address: ADDRESS, auth: "oauth", by: "admin@markie.dev" });
  const source = createMcpThreadResearch({ db: t.db, encryptionKey: KEY, fetch: fake.fetcher });
  const signIn = async () => {
    const { pending } = await begin(ADDRESS, "", "https://markie.example/cb", "admin@markie.dev", fake.fetcher);
    await saveAccess(t.db, KEY, await finish(pending, "one-time-code", fake.fetcher), "admin@markie.dev");
  };
  return { ...t, ...fake, source, signIn };
}
const QUERY = { terms: "best crm", subreddit: null, period: "week" as const, limit: 25 };

describe("the shared research-tool connection", () => {
  it("is not usable until an admin has signed in, then searches for every org", async () => {
    const t = await connected();
    expect(await t.source.available()).toBe(false);
    await expect(t.source.search(QUERY)).rejects.toMatchObject({ name: "ResearchUnavailable" });

    await t.signIn();
    expect(await t.source.available()).toBe(true);
    const hits = await t.source.search(QUERY);
    expect(hits.map((h) => h.url)).toEqual([
      "https://www.reddit.com/r/smallbusiness/comments/abc123/which_crm/",
      "https://www.reddit.com/r/saas/comments/def456/second/",
    ]);
    expect(JSON.stringify(hits)).not.toContain("secret_author");
    expect(JSON.stringify(hits)).not.toContain("another_author");
    expect(t.state.calls[0]).toEqual({
      name: "execute_operation",
      arguments: { operation_id: "search_subreddit", parameters: { subreddit_name: "all", query: "best crm", sort: "relevance", time_filter: "week", limit: 25 } },
    });
  });

  it("gets a new token when the old one is about to end, and when the tool refuses it", async () => {
    const t = await connected();
    await t.signIn();
    // About to end: refreshed before the search.
    const c = await loadConnection(t.db, KEY);
    await saveAccess(t.db, KEY, { ...c!.access!, expiresAt: Date.now() + 30_000 }, "admin@markie.dev");
    await t.source.search(QUERY);
    expect(t.state.refreshes).toBe(1);
    expect((await loadConnection(t.db, KEY))!.access).toMatchObject({ token: "token-1", refreshToken: "refresh-1" });

    // Still valid by the clock, but the tool no longer accepts it: one refresh, then it works.
    t.state.valid = new Set();
    expect(await t.source.search(QUERY)).toHaveLength(2);
    expect(t.state.refreshes).toBe(2);
    expect(await t.source.available()).toBe(true);
  });

  it("stops and asks for a new sign-in when the tool refuses the refresh", async () => {
    const t = await connected({ refuseRefresh: true });
    await t.signIn();
    t.state.valid = new Set();
    await expect(t.source.search(QUERY)).rejects.toMatchObject({ name: "ResearchUnavailable" });
    const c = await loadConnection(t.db, KEY);
    expect(c).toMatchObject({ status: "needs_sign_in", lastError: "The sign-in has ended. Sign in again." });
    expect(await t.source.available()).toBe(false);
    // No further requests are sent until an admin signs in again.
    const before = t.state.requests.length;
    await expect(t.source.search(QUERY)).rejects.toMatchObject({ name: "ResearchUnavailable" });
    expect(t.state.requests.length).toBe(before);
  });

  it("works with a fixed access key, and with no sign-in at all, for a self-hosted server", async () => {
    const withKey = await connected();
    await saveTool(withKey.db, KEY, { address: ADDRESS, auth: "key", accessKey: "key-1", by: "admin@markie.dev" });
    expect(await withKey.source.search(QUERY)).toHaveLength(2);

    const open = await connected({ open: true });
    await saveTool(open.db, KEY, { address: ADDRESS, auth: "none", by: "admin@markie.dev" });
    expect(await open.source.search(QUERY)).toHaveLength(2);
    expect(await tokenFor(open.db, KEY)).toBeNull();
  });

  it("refuses a server whose only tools write, and records why for admins", async () => {
    const t = await connected({ open: true, tools: [{ name: "create_post", inputSchema: { properties: { query: {} } } }] });
    await saveTool(t.db, KEY, { address: ADDRESS, auth: "none", by: "admin@markie.dev" });
    await expect(t.source.search(QUERY)).rejects.toMatchObject({ name: "ResearchUnavailable" });
    expect(t.state.calls).toHaveLength(0);
    expect((await loadConnection(t.db, KEY))!.lastError).toContain("no read-only search");
  });

  it("reports a failure that Dialog hides inside a successful answer", async () => {
    const t = await connected({ open: true, answer: { success: false, error: "rate limited" } });
    await saveTool(t.db, KEY, { address: ADDRESS, auth: "none", by: "admin@markie.dev" });
    await expect(t.source.search(QUERY)).rejects.toThrow("Its search failed");
    expect((await loadConnection(t.db, KEY))!.status).toBe("connected");
  });

  it("cannot be read by any organisation's session, and holds no token in plain text", async () => {
    const t = await connected();
    await t.signIn();
    await expect(t.db.withOrg(ORG, (tx) => tx.query(`select * from research_tool`))).rejects.toThrow(/permission denied/);
    await expect(t.db.withOrg(ORG, (tx) => tx.query(`update research_tool set address = 'https://evil.example'`))).rejects.toThrow(/permission denied/);
    // And the platform role sees no organisation's data.
    await expect(t.db.asPlatform((tx) => tx.query(`select * from reddit_profiles`))).rejects.toThrow(/permission denied/);
    const [row] = await t.db.asPlatform((tx) => tx.query<{ access_enc: string }>(`select access_enc from research_tool`));
    expect(row.access_enc).not.toContain("token-0");
    expect(row.access_enc).not.toContain("refresh-0");
    // Another key cannot open it: as good as not signed in.
    const other = await loadConnection(t.db, Buffer.alloc(32, 9).toString("base64"));
    expect(other!.access).toBeNull();
  });
});

// Any source, including one you write yourself, must pass these.
describe.each<[string, () => Promise<ThreadResearch>, boolean]>([
  ["stub", async () => createStubThreadResearch(), true],
  ["off", async () => createNoThreadResearch(), false],
  ["custom (not written yet)", async () => createCustomThreadResearch(), false],
  ["mcp", async () => { const t = await connected(); await t.signIn(); return t.source; }, true],
])("the thread-source contract: %s", (_name, make, usable) => {
  it("says whether it can be used, and either finds threads or says it is unavailable", async () => {
    const source = await make();
    expect(await source.available()).toBe(usable);
    if (!usable) {
      await expect(source.search(QUERY)).rejects.toMatchObject({ name: "ResearchUnavailable" });
      return;
    }
    const hits = await source.search(QUERY);
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) {
      expect(Object.keys(hit).sort()).toEqual(["postedAt", "snippet", "title", "url"]);
      expect(hit.postedAt === null || hit.postedAt instanceof Date).toBe(true);
    }
  });
});

async function freshScan(opts: { unavailable?: boolean } = {}) {
  const t = await createTestDeps();
  const threadResearch = createStubThreadResearch({ unavailable: opts.unavailable, now: () => NOW });
  const profile = RedditProfile.parse({ productName: "Acme Inbox", description: "A shared inbox for small support teams.", audience: "", keywords: ["shared inbox"], competitors: [], subreddits: ["saas"] });
  const scanId = await t.db.withOrg(ORG, async (tx) => {
    await saveProfile(tx, ORG, profile);
    const [s] = await tx.query<{ id: string }>(`insert into reddit_scans (org_id, kind, searches) values ($1, 'fresh', $2::text::jsonb) returning id`, [ORG, JSON.stringify(buildSearches(profile))]);
    return s.id;
  });
  const ctx = { ...t.deps, threadResearch, orgId: ORG, scanId };
  const q = <T>(sql: string, params: unknown[] = []) => t.db.withOrg(ORG, (tx) => tx.query<T>(sql, params));
  return { ...t, ctx, threadResearch, scanId, q };
}

describe("a new-threads scan", () => {
  it("asks the research source, keeps the past week, stores dates and counts recency", async () => {
    const t = await freshScan();
    const n = await beginScan(t.ctx);
    for (let i = 0; i < n; i++) await runSearch(t.ctx, i, NOW);
    expect(t.threadResearch.calls).toEqual([
      { terms: "best shared inbox", subreddit: null, period: "week", limit: 25 },
      { terms: '"shared inbox"', subreddit: "saas", period: "week", limit: 25 },
    ]);
    expect(t.threadSearch.calls).toHaveLength(0); // Google is not used
    expect(await countThreads(t.ctx)).toBe(2); // the 400-day-old thread and the non-Reddit link are dropped

    for (let i = 0; i < MAX_SCORED; i++) if ((await scoreNext(t.ctx)) !== "more") break;
    await finishScan(t.ctx, null, NOW);
    const threads = await t.q<{ snippet: string; posted_at: Date; google_position: number | null; score: number; breakdown: { dimension: string; rating: number | null; contribution: number }[] }>(
      `select snippet, posted_at, google_position, score, breakdown from reddit_threads order by external_id`,
    );
    expect(threads).toHaveLength(2);
    for (const th of threads) {
      expect(th.snippet).toContain("[user] asks");
      expect(new Date(th.posted_at).toISOString()).toBe("2026-12-27T12:00:00.000Z");
      // A place in the tool's results is no Google ranking.
      expect(th.google_position).toBeNull();
      expect(th.breakdown.find((b) => b.dimension === "search_visibility")).toMatchObject({ rating: null, contribution: 0 });
      // Two days old rates 75 on recency, which now counts.
      expect(th.breakdown.find((b) => b.dimension === "recency")).toMatchObject({ rating: 75 });
      expect(th.score).toBe(69);
    }
  });

  it("fails with a message for customers when the source cannot be used, without retrying", async () => {
    const t = await freshScan({ unavailable: true });
    const n = await beginScan(t.ctx);
    for (let i = 0; i < n; i++) await runSearch(t.ctx, i, NOW);
    expect(t.threadResearch.calls).toHaveLength(2); // once per search
    await expect(countThreads(t.ctx)).rejects.toThrow(FRESH_UNAVAILABLE);
  });
});

describe("starting a new-threads scan", () => {
  const profile = RedditProfile.parse({ productName: "Acme Inbox", description: "A shared inbox for small support teams.", audience: "", keywords: ["shared inbox"], competitors: ["Front"], subreddits: [] });

  it("is refused before anything is created when the source cannot be used", async () => {
    const t = await createTestDeps();
    setDeps({ ...t.deps, threadResearch: createNoThreadResearch() });
    try {
      await t.db.withOrg(ORG, (tx) => saveProfile(tx, ORG, profile));
      await expect(redditThreads.createAndStart(ORG, { kind: "fresh" })).rejects.toMatchObject({ name: "FreshUnavailable" });
      expect(await t.db.withOrg(ORG, (tx) => tx.query(`select 1 from reddit_scans`))).toHaveLength(0);
    } finally {
      setDeps(undefined);
    }
  });

  it("is refused once the organisation has used its share of the shared account for the day", async () => {
    const t = await createTestDeps();
    setDeps(t.deps);
    try {
      await t.db.withOrg(ORG, async (tx) => {
        await saveProfile(tx, ORG, profile);
        // 58 research searches already today; this profile needs 4 more; the default cap is 60.
        await tx.query(`insert into reddit_scans (org_id, kind, status, searches) values ($1, 'fresh', 'completed', $2::text::jsonb)`, [ORG, JSON.stringify(Array.from({ length: 58 }, (_, i) => ({ query: `q${i}`, ranks: true })))]);
      });
      await expect(redditThreads.createAndStart(ORG, { kind: "fresh" })).rejects.toMatchObject({ name: "ResearchLimitReached" });
      expect(await t.db.withOrg(ORG, (tx) => tx.query(`select 1 from reddit_scans`))).toHaveLength(1);
    } finally {
      setDeps(undefined);
    }
  });
});
