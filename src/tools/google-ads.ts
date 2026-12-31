import { accessToken, GoogleAdsAuthError, type GoogleAdsOAuthConfig } from "../ads/google/oauth";

/** Google said no. Nothing was created, so trying again later is safe. */
export class AdsRefused extends Error {
  constructor(
    message: string,
    /** The stored sign-in is no longer accepted: the person has to connect again. */
    public signInNeeded = false,
    /** Google's own name for the first error, such as "DUPLICATE_CAMPAIGN_NAME". */
    public reason: string | null = null,
  ) {
    super(message);
  }
}

/** No clear answer (timeout, network, server error): the campaign may or may not exist in Google Ads. */
export class AdsUnknown extends Error {}

export type AdsAccount = { id: string; name: string; currency: string; test: boolean; /** The manager account it is reached through. */ loginId: string | null };
/** One entry of a Google Ads mutate request, as the API takes it. */
export type Operation = Record<string, { create: Record<string, unknown> }>;

/**
 * Everything Markie does in Google Ads: list the accounts a person can use, and check or create
 * one campaign. Replaceable, so tests never reach Google.
 */
export type GoogleAdsApi = {
  /** `blocked` counts real accounts this Google Cloud project is not yet allowed to use. */
  listAccounts(refreshToken: string): Promise<{ accounts: AdsAccount[]; blocked: number }>;
  /** All the operations or none. With `validateOnly`, Google checks them and creates nothing. */
  mutate(args: { refreshToken: string; customerId: string; loginId: string | null; operations: Operation[]; validateOnly: boolean }): Promise<{ campaign: string | null }>;
  /** A read-only report: the rows a query returns. Changes nothing, so an unanswered one is safe to repeat. */
  search(args: { refreshToken: string; customerId: string; loginId: string | null; query: string }): Promise<Record<string, unknown>[]>;
};

const CUSTOMER_ID = /^\d{1,12}$/;
const CAMPAIGN = /^customers\/\d{1,12}\/campaigns\/\d{1,20}$/;
const MAX_ACCOUNTS = 50;
/** Google's name for "this project may only use test accounts" (and its name in older versions). */
const NOT_FOR_PRODUCTION = ["CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION", "DEVELOPER_TOKEN_NOT_APPROVED"];

type GoogleError = { message?: unknown; details?: { errors?: { errorCode?: Record<string, unknown>; message?: unknown }[] }[] };

/** A refusal in Google's own words. Its messages describe the request, never the token. */
function refusal(status: number, body: unknown): AdsRefused {
  const first = Array.isArray(body) ? body[0] : body;
  const e: GoogleError = (first as { error?: GoogleError })?.error ?? (first as GoogleError) ?? {};
  const errors = (Array.isArray(e.details) ? e.details : []).flatMap((d) => (Array.isArray(d?.errors) ? d.errors : []));
  const reasons = errors.flatMap((x) => Object.values(x.errorCode ?? {})).filter((v): v is string => typeof v === "string");
  const said = [...new Set(errors.map((x) => x.message).filter((m): m is string => typeof m === "string" && m.length > 0))].slice(0, 3).join(" ");
  const signIn = status === 401 || reasons.some((r) => r.startsWith("OAUTH_TOKEN") || r === "GOOGLE_ACCOUNT_COOKIE_INVALID");
  const message = said || (typeof e.message === "string" && e.message) || `Google Ads refused the request (${status}).`;
  return new AdsRefused(message.slice(0, 400), signIn, reasons[0] ?? null);
}

export function createGoogleAdsApi(cfg: GoogleAdsOAuthConfig, version: string): GoogleAdsApi {
  const doFetch = cfg.fetch ?? fetch;
  const base = `https://googleads.googleapis.com/${version}`;

  /** A token for this request. A failure here means nothing was sent to Google Ads at all. */
  async function tokenFor(refreshToken: string): Promise<string> {
    try {
      return await accessToken(cfg, refreshToken);
    } catch (err) {
      if (!(err instanceof GoogleAdsAuthError)) throw err;
      if (err.code === "invalid_grant") throw new AdsRefused("Google no longer accepts this sign-in. Connect Google Ads again.", true);
      throw new AdsRefused("Google did not confirm the sign-in. Nothing was sent. Try again in a minute.");
    }
  }

  /** One request. The token travels in a header, never in the address. Throws AdsUnknown when there is no clear answer. */
  async function call(token: string, method: "GET" | "POST", path: string, loginId: string | null, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(`${base}/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(loginId ? { "login-customer-id": loginId } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new AdsUnknown("Google Ads did not answer.");
    }
    if (res.status >= 500) throw new AdsUnknown(`Google Ads answered with an error (${res.status}).`);
    const json: unknown = await res.json().catch(() => ({}));
    if (!res.ok) throw refusal(res.status, json);
    return json;
  }

  type Row = { id?: unknown; descriptiveName?: unknown; currencyCode?: unknown; testAccount?: unknown; manager?: unknown; status?: unknown };
  const search = async (token: string, customerId: string, loginId: string | null, query: string) => {
    const body = (await call(token, "POST", `customers/${customerId}/googleAds:search`, loginId, { query })) as { results?: unknown };
    return Array.isArray(body.results) ? (body.results as { customer?: Row; customerClient?: Row }[]) : [];
  };
  /** Names come from Google Ads: shown as text, never used for anything else. */
  const account = (row: Row | undefined, loginId: string | null): AdsAccount | null => {
    const id = String(row?.id ?? "");
    if (!row || !CUSTOMER_ID.test(id) || row.manager === true) return null;
    if (typeof row.status === "string" && row.status !== "ENABLED") return null;
    const name = (typeof row.descriptiveName === "string" ? row.descriptiveName : "").replace(/\s+/g, " ").trim().slice(0, 120);
    return { id, name: name || `Account ${id}`, currency: typeof row.currencyCode === "string" ? row.currencyCode.slice(0, 3).toUpperCase() : "", test: row.testAccount === true, loginId };
  };

  return {
    async listAccounts(refreshToken) {
      const token = await tokenFor(refreshToken);
      const listed = (await call(token, "GET", "customers:listAccessibleCustomers", null)) as { resourceNames?: unknown };
      const ids = (Array.isArray(listed.resourceNames) ? listed.resourceNames : [])
        .map((n) => String(n).replace(/^customers\//, ""))
        .filter((id) => CUSTOMER_ID.test(id))
        .slice(0, 20);
      const found = new Map<string, AdsAccount>();
      let blocked = 0;
      for (const id of ids) {
        try {
          const [row] = await search(
            token,
            id,
            null,
            "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.test_account, customer.manager, customer.status FROM customer LIMIT 1",
          );
          if (row?.customer?.manager === true) {
            // A manager account holds no campaigns: offer the accounts directly under it.
            const clients = await search(
              token,
              id,
              id,
              "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.test_account, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.level <= 1",
            );
            for (const c of clients) {
              const a = account(c.customerClient, id);
              if (a && !found.has(a.id)) found.set(a.id, a);
            }
          } else {
            const a = account(row?.customer, null);
            if (a) found.set(a.id, a); // reached directly: no manager needed
          }
        } catch (err) {
          if (!(err instanceof AdsRefused) || err.signInNeeded) throw err;
          // An account that cannot be read (closed, or not allowed for this project) is not offered.
          if (err.reason && NOT_FOR_PRODUCTION.includes(err.reason)) blocked++;
        }
      }
      return { accounts: [...found.values()].slice(0, MAX_ACCOUNTS), blocked };
    },

    async search({ refreshToken, customerId, loginId, query }) {
      if (!CUSTOMER_ID.test(customerId)) throw new AdsRefused("That is not a Google Ads account.");
      return (await search(await tokenFor(refreshToken), customerId, loginId, query)) as Record<string, unknown>[];
    },

    async mutate({ refreshToken, customerId, loginId, operations, validateOnly }) {
      if (!CUSTOMER_ID.test(customerId)) throw new AdsRefused("That is not a Google Ads account.");
      const token = await tokenFor(refreshToken);
      let body: unknown;
      try {
        body = await call(token, "POST", `customers/${customerId}/googleAds:mutate`, loginId, { mutateOperations: operations, validateOnly, partialFailure: false });
      } catch (err) {
        // A check creates nothing, so an unanswered check is safe to repeat.
        if (validateOnly && err instanceof AdsUnknown) throw new AdsRefused("Google Ads did not answer the check. Nothing was created. Try again in a minute.");
        throw err;
      }
      if (validateOnly) return { campaign: null };
      const responses = (body as { mutateOperationResponses?: unknown }).mutateOperationResponses;
      for (const r of Array.isArray(responses) ? responses : []) {
        const name = (r as { campaignResult?: { resourceName?: unknown } })?.campaignResult?.resourceName;
        if (typeof name === "string" && CAMPAIGN.test(name)) return { campaign: name };
      }
      // Accepted, but without a campaign we can read: it exists, its id is just not known.
      throw new AdsUnknown("Google Ads accepted the campaign but did not say which one it is.");
    },
  };
}

/**
 * Practice mode: behaves like Google Ads and sends nothing anywhere. It makes no
 * network request at all, whatever it is given.
 */
export function createPracticeGoogleAdsApi(): GoogleAdsApi {
  return {
    async listAccounts() {
      return { accounts: [], blocked: 0 };
    },
    async mutate() {
      return { campaign: null };
    },
    async search() {
      return [];
    },
  };
}

/** For tests: records what was sent and answers as told. */
export function createStubGoogleAdsApi(opts: { fail?: "refused" | "token" | "unknown"; failCheck?: boolean; accounts?: AdsAccount[]; /** What a report query returns. */ rows?: (query: string) => Record<string, unknown>[] } = {}) {
  const queries: { customerId: string; loginId: string | null; refreshToken: string; query: string }[] = [];
  const calls: { customerId: string; loginId: string | null; refreshToken: string; operations: Operation[]; validateOnly: boolean }[] = [];
  const api: GoogleAdsApi = {
    async listAccounts() {
      return { accounts: opts.accounts ?? [], blocked: 0 };
    },
    async mutate(args) {
      calls.push(args);
      if (args.validateOnly) {
        if (opts.failCheck) throw new AdsRefused("The final URL is not reachable.", false, "INVALID_FINAL_URL");
        return { campaign: null };
      }
      if (opts.fail === "refused") throw new AdsRefused("A campaign with this name already exists.", false, "DUPLICATE_CAMPAIGN_NAME");
      if (opts.fail === "token") throw new AdsRefused("Google no longer accepts this sign-in.", true);
      if (opts.fail === "unknown") throw new AdsUnknown("Google Ads did not answer.");
      return { campaign: `customers/${args.customerId}/campaigns/7000${calls.length}` };
    },
    async search(args) {
      queries.push(args);
      if (opts.fail === "refused") throw new AdsRefused("The caller does not have permission.", false, "USER_PERMISSION_DENIED");
      if (opts.fail === "token") throw new AdsRefused("Google no longer accepts this sign-in.", true);
      if (opts.fail === "unknown") throw new AdsUnknown("Google Ads did not answer.");
      return opts.rows?.(args.query) ?? [];
    },
  };
  return Object.assign(api, { calls, queries });
}
