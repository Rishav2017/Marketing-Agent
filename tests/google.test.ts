import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { listGaProperties, runGaReport } from "@/src/google/analytics";
import { disconnect, getAccessToken, getConnection, saveConnection } from "@/src/google/connection";
import { decrypt, encrypt } from "@/src/google/crypto";
import { authUrl, exchangeCode, GoogleAuthError, refreshAccessToken } from "@/src/google/oauth";
import { listGscSites, matchGscSite, queryGsc } from "@/src/google/search-console";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const key = randomBytes(32).toString("base64");
type Call = { url: string; method: string; headers: Record<string, string>; body: string };

function fakeFetch(handler: (c: Call) => unknown, status = 200) {
  const calls: Call[] = [];
  const doFetch = (async (url: string, init: RequestInit = {}) => {
    const call = { url: String(url), method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: String(init.body ?? "") };
    calls.push(call);
    return new Response(JSON.stringify(handler(call)), { status });
  }) as never as typeof fetch;
  return { doFetch, calls };
}
const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.y`;
const ALL_SCOPES = "openid email https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly";

describe("token encryption", () => {
  it("round-trips, never stores the plain token, and rejects tampering or a wrong key", () => {
    const sealed = encrypt("1//refresh-token", key);
    expect(sealed).not.toContain("refresh-token");
    expect(decrypt(sealed, key)).toBe("1//refresh-token");
    expect(encrypt("1//refresh-token", key)).not.toBe(sealed); // fresh IV each time
    expect(() => decrypt(sealed, randomBytes(32).toString("base64"))).toThrow();
    const tampered = Buffer.from(sealed, "base64");
    tampered[tampered.length - 1] ^= 1;
    expect(() => decrypt(tampered.toString("base64"), key)).toThrow();
    expect(() => encrypt("x", "too-short")).toThrow(/32 bytes/);
  });
});

describe("Google OAuth", () => {
  const cfg = (doFetch: typeof fetch) => ({ clientId: "cid", clientSecret: "csecret", redirectUri: "http://localhost:3000/connect/google/callback", fetch: doFetch });

  it("asks for read-only scopes and offline access", () => {
    const url = new URL(authUrl(cfg(fetch), "state-123"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const scope = url.searchParams.get("scope")!;
    expect(scope).toContain("webmasters.readonly");
    expect(scope).toContain("analytics.readonly");
    expect(scope).not.toMatch(/auth\/(webmasters|analytics)(\s|$)/); // no write scopes
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/connect/google/callback");
    expect(url.toString()).not.toContain("csecret");
  });

  it("exchanges the code for a refresh token and the account email", async () => {
    const { doFetch, calls } = fakeFetch(() => ({ access_token: "at", refresh_token: "rt", scope: ALL_SCOPES, id_token: idToken("me@example.com") }));
    const out = await exchangeCode(cfg(doFetch), "the-code");
    expect(out).toMatchObject({ refreshToken: "rt", email: "me@example.com" });
    const body = new URLSearchParams(calls[0].body);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(Object.fromEntries(body)).toMatchObject({ code: "the-code", grant_type: "authorization_code", client_id: "cid" });
  });

  it("refuses a grant where the user unticked Search Console or Analytics", async () => {
    const { doFetch } = fakeFetch(() => ({ access_token: "at", refresh_token: "rt", scope: "openid email https://www.googleapis.com/auth/webmasters.readonly" }));
    const err = await exchangeCode(cfg(doFetch), "c").catch((e) => e);
    expect(err).toBeInstanceOf(GoogleAuthError);
    expect(err.code).toBe("missing_scopes");
  });

  it("reports Google's error without echoing the client secret", async () => {
    const { doFetch } = fakeFetch(() => ({ error: "invalid_grant", error_description: "Token has been expired or revoked." }), 400);
    const err = await refreshAccessToken(cfg(doFetch), "rt").catch((e) => e);
    expect(err.message).toMatch(/invalid_grant.*expired or revoked/);
    expect(err.message).not.toContain("csecret");
  });
});

describe("Search Console client", () => {
  it("lists verified properties and queries search performance", async () => {
    const { doFetch, calls } = fakeFetch((c) =>
      c.url.endsWith("/sites")
        ? { siteEntry: [{ siteUrl: "sc-domain:x.example", permissionLevel: "siteOwner" }, { siteUrl: "https://y.example/", permissionLevel: "siteUnverifiedUser" }] }
        : { rows: [{ keys: ["ai app builder", "https://x.example/"], clicks: 12, impressions: 340, ctr: 0.035, position: 7.2 }] },
    );
    expect(await listGscSites("tok", doFetch)).toEqual([{ siteUrl: "sc-domain:x.example", permissionLevel: "siteOwner" }]);
    const rows = await queryGsc("tok", "sc-domain:x.example", { startDate: "2026-11-01", endDate: "2026-11-28", dimensions: ["query", "page"] }, doFetch);
    expect(rows[0]).toMatchObject({ keys: ["ai app builder", "https://x.example/"], clicks: 12, position: 7.2 });
    expect(calls[1].url).toBe("https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Ax.example/searchAnalytics/query");
    expect(calls[1].headers.authorization).toBe("Bearer tok");
    expect(JSON.parse(calls[1].body)).toMatchObject({ dimensions: ["query", "page"], rowLimit: 1000 });
  });

  it("matches a domain to its property, preferring the domain property", () => {
    const sites = [
      { siteUrl: "http://www.x.example/", permissionLevel: "siteOwner" },
      { siteUrl: "https://www.x.example/", permissionLevel: "siteOwner" },
      { siteUrl: "sc-domain:x.example", permissionLevel: "siteFullUser" },
      { siteUrl: "sc-domain:other.example", permissionLevel: "siteOwner" },
    ];
    expect(matchGscSite(sites, "x.example")?.siteUrl).toBe("sc-domain:x.example");
    expect(matchGscSite(sites.slice(0, 2), "www.x.example")?.siteUrl).toBe("https://www.x.example/");
    expect(matchGscSite(sites, "nope.example")).toBeUndefined();
  });
});

describe("Analytics client", () => {
  it("lists properties across accounts and pages", async () => {
    const { doFetch, calls } = fakeFetch((c) =>
      c.url.includes("pageToken=p2")
        ? { accountSummaries: [{ displayName: "Acct B", propertySummaries: [{ property: "properties/222", displayName: "Site B" }] }] }
        : { accountSummaries: [{ displayName: "Acct A", propertySummaries: [{ property: "properties/111", displayName: "Site A" }] }], nextPageToken: "p2" },
    );
    expect(await listGaProperties("tok", doFetch)).toEqual([
      { propertyId: "111", displayName: "Site A", account: "Acct A" },
      { propertyId: "222", displayName: "Site B", account: "Acct B" },
    ]);
    expect(calls.length).toBe(2);
  });

  it("runs a report, filters to organic search and returns numbers", async () => {
    const { doFetch, calls } = fakeFetch(() => ({
      rows: [{ dimensionValues: [{ value: "/pricing" }], metricValues: [{ value: "431" }, { value: "0.62" }] }],
    }));
    const rows = await runGaReport("tok", "111", { startDate: "28daysAgo", endDate: "yesterday", dimensions: ["landingPage"], metrics: ["sessions", "engagementRate"], organicOnly: true }, doFetch);
    expect(rows).toEqual([{ dimensions: ["/pricing"], metrics: [431, 0.62] }]);
    expect(calls[0].url).toBe("https://analyticsdata.googleapis.com/v1beta/properties/111:runReport");
    expect(JSON.parse(calls[0].body).dimensionFilter.filter.stringFilter.value).toBe("Organic Search");
    await expect(runGaReport("tok", "111/../x", { startDate: "a", endDate: "b", dimensions: [], metrics: [] }, doFetch)).rejects.toThrow(/Invalid/);
  });

  it("surfaces an API error with Google's message", async () => {
    const { doFetch } = fakeFetch(() => ({ error: { message: "User does not have sufficient permissions for this property." } }), 403);
    await expect(runGaReport("tok", "111", { startDate: "a", endDate: "b", dimensions: [], metrics: ["sessions"] }, doFetch)).rejects.toThrow(/403.*sufficient permissions/);
  });
});

describe("stored Google connection", () => {
  it("stores the refresh token encrypted, per org, and hands out access tokens", async () => {
    const { db, pg } = await createTestDb();
    const { doFetch, calls } = fakeFetch(() => ({ access_token: "fresh-access-token" }));
    const settings = { encryptionKey: key, oauth: { clientId: "cid", clientSecret: "cs", redirectUri: "http://localhost/cb", fetch: doFetch } };

    await saveConnection(db, settings, { orgId: ORG, userId: "00000000-0000-0000-0000-00000000000a", email: "me@example.com", refreshToken: "1//secret-refresh", scopes: ["a", "b"] });
    await saveConnection(db, settings, { orgId: ORG, userId: "00000000-0000-0000-0000-00000000000a", email: "me2@example.com", refreshToken: "1//secret-refresh-2", scopes: ["a", "b"] });

    const raw = await pg.query<{ refresh_token_enc: string }>(`select refresh_token_enc from google_connections`);
    expect(raw.rows.length).toBe(1);
    expect(raw.rows[0].refresh_token_enc).not.toContain("secret-refresh");

    expect((await getConnection(db, ORG))?.email).toBe("me2@example.com");
    expect(await getConnection(db, OTHER_ORG)).toBeNull();
    expect(await getAccessToken(db, settings, OTHER_ORG)).toBeNull();

    expect(await getAccessToken(db, settings, ORG)).toBe("fresh-access-token");
    expect(new URLSearchParams(calls[0].body).get("refresh_token")).toBe("1//secret-refresh-2");

    await disconnect(db, settings, ORG);
    expect(await getConnection(db, ORG)).toBeNull();
    expect(calls.at(-1)!.url).toBe("https://oauth2.googleapis.com/revoke");
  });
});
