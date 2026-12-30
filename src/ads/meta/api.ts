import { AdsRefused, AdsUnknown } from "../google/api";

export type MetaAdAccount = { id: string; name: string; currency: string };
export type MetaPage = { id: string; name: string };
/** Fields of one create request. Objects are sent as JSON, as the Marketing API takes them. */
export type Params = Record<string, string | number | boolean | object>;
export type CreateKind = "campaigns" | "adsets" | "adcreatives" | "ads";

/**
 * Everything Markie does in a Meta ad account: list what a person can use, check a campaign,
 * and create a campaign, an ad set, an image, creatives and ads. Replaceable, so tests never reach Meta.
 *
 * Throws AdsRefused for a clear no (nothing was created by that request) and AdsUnknown when
 * there is no clear answer.
 */
export type MetaAdsApi = {
  listAccounts(token: string): Promise<MetaAdAccount[]>;
  listPages(token: string): Promise<MetaPage[]>;
  /** Meta checks the campaign's fields and creates nothing. */
  validateCampaign(token: string, accountId: string, params: Params): Promise<void>;
  /**
   * Creates one object. `key` is Meta's idempotency key: sending the same request again with the
   * same key returns the first object instead of making a second (Marketing API, "Idempotent requests").
   */
  create(token: string, accountId: string, kind: CreateKind, params: Params, key: string): Promise<{ id: string }>;
  /** Puts the image in the ad account's library. The same image always gets the same hash. */
  uploadImage(token: string, accountId: string, image: { bytes: Buffer; name: string }): Promise<{ hash: string }>;
  /** A read of one object or one of its lists, such as "<campaign id>/insights". Changes nothing. */
  get(token: string, path: string, params: Record<string, string>): Promise<Record<string, unknown>>;
};

const ID = /^\d{1,30}$/;
/** Meta's code for "this token is no longer accepted" (Graph API error handling). */
const TOKEN_INVALID = 190;
/** Too many requests: the app, the person or the ad account is being held back for a while. */
const RATE_LIMITED = new Set([4, 17, 613, 80000, 80003, 80004, 80014]);

type GraphError = { message?: unknown; code?: unknown; error_user_msg?: unknown };

/** A refusal in Meta's own words. Its messages describe the request, never the token. */
function refusal(status: number, e: GraphError | undefined): AdsRefused {
  const code = typeof e?.code === "number" ? e.code : null;
  const said = [e?.error_user_msg, e?.message].find((m): m is string => typeof m === "string" && m.length > 0);
  if (code !== null && RATE_LIMITED.has(code)) return new AdsRefused("Meta is limiting requests for this ad account right now. Wait a few minutes, then continue.", false, String(code));
  return new AdsRefused((said ?? `Meta refused the request (${status}).`).slice(0, 400), code === TOKEN_INVALID, code === null ? null : String(code));
}

export function createMetaAdsApi(version: string, doFetch: typeof fetch = fetch): MetaAdsApi {
  const base = `https://graph.facebook.com/${version}`;

  /** One request. Throws AdsUnknown when there is no clear answer. */
  async function send(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await doFetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new AdsUnknown("Meta did not answer.");
    }
    if (res.status >= 500) throw new AdsUnknown(`Meta answered with an error (${res.status}).`);
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: GraphError };
    if (!res.ok || body.error) throw refusal(res.status, body.error);
    return body;
  }
  /** A read. The token travels in a header, never in the address. */
  const get = (token: string, path: string, params: Record<string, string>) => send(`${base}/${path}?${new URLSearchParams(params)}`, { headers: { authorization: `Bearer ${token}` } });
  /** A write, as a form. The token goes in the body, as Meta's own examples send it. */
  const post = (token: string, path: string, params: Params, key?: string) => {
    const body = new URLSearchParams({ access_token: token });
    for (const [k, v] of Object.entries(params)) body.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    return send(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...(key ? { "X-Client-Idempotent-Key": key } : {}) }, body });
  };
  const account = (id: string) => {
    if (!ID.test(id)) throw new AdsRefused("That is not a Meta ad account.");
    return `act_${id}`;
  };
  /** Names come from Meta: shown as text, never used for anything else. */
  const nameOf = (v: unknown, fallback: string) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 120) : "") || fallback;

  return {
    async listAccounts(token) {
      const body = await get(token, "me/adaccounts", { fields: "account_id,name,currency,account_status", limit: "100" });
      const found: MetaAdAccount[] = [];
      for (const raw of Array.isArray(body.data) ? body.data : []) {
        const a = raw as { account_id?: unknown; name?: unknown; currency?: unknown; account_status?: unknown };
        const id = String(a.account_id ?? "");
        // 1 is ACTIVE (Ad Account reference). A disabled or closed account cannot take a campaign.
        if (!ID.test(id) || a.account_status !== 1) continue;
        found.push({ id, name: nameOf(a.name, `Ad account ${id}`), currency: typeof a.currency === "string" ? a.currency.slice(0, 3).toUpperCase() : "" });
      }
      return found;
    },

    async listPages(token) {
      const body = await get(token, "me/accounts", { fields: "id,name,tasks", limit: "100" });
      const found: MetaPage[] = [];
      for (const raw of Array.isArray(body.data) ? body.data : []) {
        const p = raw as { id?: unknown; name?: unknown; tasks?: unknown };
        if (typeof p.id !== "string" || !ID.test(p.id)) continue;
        // The ADVERTISE task is what lets a person create ads for a Page (Pages API overview).
        if (Array.isArray(p.tasks) && !p.tasks.includes("ADVERTISE")) continue;
        found.push({ id: p.id, name: nameOf(p.name, "your Facebook Page") });
      }
      return found;
    },

    async get(token, path, params) {
      if (!/^\d{1,30}(\/(ads|insights))?$/.test(path)) throw new AdsRefused("That is not something Markie reads from Meta.");
      return get(token, path, params);
    },

    async validateCampaign(token, accountId, params) {
      try {
        await post(token, `${account(accountId)}/campaigns`, { ...params, execution_options: ["validate_only"] });
      } catch (err) {
        // A check creates nothing, so an unanswered check is safe to repeat.
        if (err instanceof AdsUnknown) throw new AdsRefused("Meta did not answer the check. Nothing was created. Try again in a minute.");
        throw err;
      }
    },

    async create(token, accountId, kind, params, key) {
      const body = await post(token, `${account(accountId)}/${kind}`, params, key);
      // Accepted, but without an id we can read: it exists, its id is just not known.
      if (typeof body.id !== "string" || !ID.test(body.id)) throw new AdsUnknown("Meta accepted the request but did not say what it created.");
      return { id: body.id };
    },

    async uploadImage(token, accountId, { bytes, name }) {
      const body = await post(token, `${account(accountId)}/adimages`, { bytes: bytes.toString("base64"), name });
      // { images: { "<file name>": { hash, url, ... } } }
      const images = body.images && typeof body.images === "object" ? Object.values(body.images as Record<string, { hash?: unknown }>) : [];
      const hash = images.map((i) => i?.hash).find((h): h is string => typeof h === "string" && /^[0-9a-f]{16,64}$/i.test(h));
      if (!hash) throw new AdsUnknown("Meta accepted the image but did not say which one it is.");
      return { hash };
    },
  };
}

/**
 * Practice mode: behaves like Meta and sends nothing anywhere. It makes no network request at
 * all, whatever it is given.
 */
export function createPracticeMetaAdsApi(): MetaAdsApi {
  return {
    async listAccounts() {
      return [];
    },
    async listPages() {
      return [];
    },
    async validateCampaign() {},
    async create() {
      return { id: "0" };
    },
    async uploadImage() {
      return { hash: "0".repeat(32) };
    },
    async get() {
      return {};
    },
  };
}

/** For tests: records what was sent and answers as told. `fail` names the step that fails and how. */
export function createStubMetaAdsApi(opts: { fail?: { at: CreateKind | "image" | "validate"; how: "refused" | "token" | "unknown"; times?: number }; /** What a read returns, or throws. */ read?: (path: string, params: Record<string, string>) => Record<string, unknown> } = {}) {
  const reads: { token: string; path: string; params: Record<string, string> }[] = [];
  const calls: { kind: CreateKind | "image" | "validate"; accountId: string; token: string; params: Params; key: string | null }[] = [];
  let failures = opts.fail?.times ?? Infinity;
  const made = new Map<string, string>();
  const maybeFail = (kind: CreateKind | "image" | "validate") => {
    if (opts.fail?.at !== kind || failures <= 0) return;
    failures--;
    if (opts.fail.how === "refused") throw new AdsRefused("Your daily budget is below the minimum.", false, "100");
    if (opts.fail.how === "token") throw new AdsRefused("Error validating access token.", true, "190");
    throw new AdsUnknown("Meta did not answer.");
  };
  const api: MetaAdsApi = {
    async listAccounts() {
      return [];
    },
    async listPages() {
      return [];
    },
    async validateCampaign(token, accountId, params) {
      calls.push({ kind: "validate", accountId, token, params, key: null });
      maybeFail("validate");
    },
    async create(token, accountId, kind, params, key) {
      calls.push({ kind, accountId, token, params, key });
      maybeFail(kind);
      // Like Meta: the same key returns the first object.
      if (!made.has(key)) made.set(key, `${9000 + made.size + 1}`);
      return { id: made.get(key)! };
    },
    async uploadImage(token, accountId, image) {
      calls.push({ kind: "image", accountId, token, params: { name: image.name, size: image.bytes.length }, key: null });
      maybeFail("image");
      return { hash: "ab".repeat(16) };
    },
    async get(token, path, params) {
      reads.push({ token, path, params });
      return opts.read?.(path, params) ?? {};
    },
  };
  return Object.assign(api, { calls, made, reads });
}
