import { PostRejected, PostUnknown, type RejectKind, type Simulation } from "../social/publish";
import type { Found } from "../social/reconcile";

/**
 * The two things Markie does on X: publish a text post as the account that connected, and read
 * that account's own recent posts to find one whose outcome is not known. Replaceable, so tests never reach X.
 */
export type XApi = {
  /**
   * `attempt` identifies one press of the button; X uses it to drop a repeat of the same request.
   * `limitedUntil`: this post went out, and X says the next must wait until then.
   */
  publish(args: { accessToken: string; text: string; attempt: string; now?: Date }): Promise<{ id: string; limitedUntil: Date | null }>;
  /** The account's own posts created at or after `since`, newest first. Read-only. */
  recentPosts(args: { accessToken: string; userId: string; since: Date }): Promise<Found[]>;
};

/** X said no. Nothing was posted, so trying again later is safe. A 401 means the person has to connect again. */
export class XRejected extends PostRejected {
  constructor(status: number, message: string, more: { kind?: RejectKind; retryAt?: Date | null } = {}) {
    super(status, message, status === 401, more);
  }
}

/** No clear answer (timeout, network, server error): the post may or may not be on X. */
export class XUnknown extends PostUnknown {}

/** Where a post can be seen. The address shape is X's usual one; the API docs do not spell it out. */
export const postUrl = (username: string, id: string) => `https://x.com/${username}/status/${id}`;

type ErrorBody = { data?: unknown; detail?: unknown; title?: unknown; type?: unknown; errors?: { message?: unknown; code?: unknown }[] };

/**
 * Why X refused, from its status, its problem type and its numbered error codes. Never from the
 * words of a message. X's docs give the problem type and the statuses; they do not give a problem
 * type for a repeated post, so "duplicate" is only recognised by the numbered code 187. A repeat
 * reported without that code is "other", and X's own words are shown.
 */
export function classify(status: number, body: ErrorBody): RejectKind {
  const codes = new Set((Array.isArray(body.errors) ? body.errors : []).map((e) => e?.code).filter((c): c is number => typeof c === "number"));
  const type = typeof body.type === "string" ? body.type.replace(/^.*\/problems\//, "") : "";
  const has = (...wanted: number[]) => wanted.some((c) => codes.has(c));
  if (status === 429 || type === "usage-capped" || has(88, 185)) return "rate_limited";
  if (status === 401 || has(32, 89, 215)) return "sign_in";
  if (has(187)) return "duplicate";
  if (has(64, 261, 326) || type === "client-forbidden" || type === "not-authorized-for-resource") return "not_permitted";
  if (status === 400 || has(186) || type === "invalid-request") return "invalid";
  return "other";
}

/** X's three limits, each with its own headers (docs: "Rate limits"). The 24-hour ones are sent when they apply. */
const LIMITS = ["x-rate-limit", "x-user-limit-24hour", "x-app-limit-24hour"];
/** With no time given by X, wait out one of its 15-minute windows. */
const DEFAULT_WAIT_MS = 15 * 60_000;
/** No limit of X's lasts longer than a day: a later time than this is not believed. */
const MAX_WAIT_MS = 25 * 3600_000;

/**
 * When posting may resume: the LATEST reset among the limits that are used up, since all of them
 * must have room. On a 429 `retry-after` counts too, and with nothing to go by, one window is waited.
 * Null when no limit is used up.
 */
export function resumeAt(headers: Headers, now: Date, refused: boolean): Date | null {
  const times: number[] = [];
  for (const limit of LIMITS) {
    const reset = Number(headers.get(`${limit}-reset`));
    if (headers.get(`${limit}-remaining`)?.trim() === "0" && Number.isFinite(reset) && reset > 0) times.push(reset * 1000);
  }
  if (refused) {
    const after = Number(headers.get("retry-after"));
    if (Number.isFinite(after) && after > 0) times.push(now.getTime() + after * 1000);
    if (!times.length) times.push(now.getTime() + DEFAULT_WAIT_MS);
  }
  const later = times.filter((t) => t > now.getTime());
  if (!later.length) return refused ? new Date(now.getTime() + DEFAULT_WAIT_MS) : null;
  return new Date(Math.min(Math.max(...later), now.getTime() + MAX_WAIT_MS));
}

const words = (body: ErrorBody) => [body.detail, body.errors?.[0]?.message, body.title].find((v): v is string => typeof v === "string" && v.length > 0);

/**
 * X API v2. "Create Post": POST /2/tweets with the text, answered with 201 and the post's id.
 * "User Posts timeline": GET /2/users/{id}/tweets, which by default gives each post's id and text.
 */
export function createXApi(doFetch: typeof fetch = fetch): XApi {
  return {
    async publish({ accessToken, text, attempt, now = new Date() }) {
      let res: Response;
      try {
        res = await doFetch("https://api.x.com/2/tweets", {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
            // Best-effort on X's side (and only when turned on for the app): Markie's own claim is the real guard.
            "idempotency-key": attempt.replace(/[^\x21-\x7e]/g, "").slice(0, 255),
          },
          body: JSON.stringify({ text }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        // The request may have reached X before the connection failed.
        throw new XUnknown("X did not answer.");
      }
      if (res.status >= 500) throw new XUnknown(`X answered with an error (${res.status}).`);
      const body = (await res.json().catch(() => ({}))) as ErrorBody & { data?: { id?: unknown } };
      if (!res.ok) {
        const kind = classify(res.status, body);
        // X's own words, kept short. They never contain the token.
        const said = words(body)?.slice(0, 200);
        if (kind === "rate_limited") throw new XRejected(res.status, said ?? "X’s limit for posting was reached.", { kind, retryAt: resumeAt(res.headers, now, true) });
        throw new XRejected(res.status, said ?? `X refused the post (${res.status}).`, { kind });
      }
      const id = body.data?.id;
      // Accepted, but without an id we can read: it is posted, the link is just not known.
      if (typeof id !== "string" || !/^\d{1,30}$/.test(id)) throw new XUnknown("X accepted the post but did not say where it is.");
      return { id, limitedUntil: resumeAt(res.headers, now, false) };
    },

    async recentPosts({ accessToken, userId, since }) {
      if (!/^\d{1,30}$/.test(userId)) throw new XRejected(400, "Not an X account id.", { kind: "invalid" });
      const url = new URL(`https://api.x.com/2/users/${userId}/tweets`);
      url.searchParams.set("max_results", "10");
      url.searchParams.set("start_time", since.toISOString().replace(/\.\d{3}Z$/, "Z"));
      let res: Response;
      try {
        res = await doFetch(url.toString(), { headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
      } catch {
        throw new XUnknown("X did not answer.");
      }
      if (res.status >= 500) throw new XUnknown(`X answered with an error (${res.status}).`);
      const body = (await res.json().catch(() => ({}))) as ErrorBody & { data?: unknown };
      if (!res.ok) throw new XRejected(res.status, words(body)?.slice(0, 200) ?? `X refused the request (${res.status}).`, { kind: classify(res.status, body) });
      // No posts in the window: X leaves "data" out.
      const data = Array.isArray(body.data) ? body.data : [];
      return data.flatMap((p: { id?: unknown; text?: unknown }) => (typeof p?.id === "string" && /^\d{1,30}$/.test(p.id) && typeof p.text === "string" ? [{ id: p.id, text: p.text }] : []));
    },
  };
}

/** Practice mode: behaves like X and sends nothing anywhere. It makes no network request at all. */
export function createPracticeXApi(simulate: Simulation = "success"): XApi {
  return {
    async publish() {
      if (simulate === "refused") throw new XRejected(403, "Practice: X would have refused this post");
      if (simulate === "no-answer") throw new XUnknown("Practice: X did not answer.");
      return { id: String(Date.now()), limitedUntil: null };
    },
    async recentPosts() {
      return [];
    },
  };
}

/** For tests: records what was sent and answers as told. */
export function createStubXApi(opts: { fail?: "rejected" | "unauthorized" | "unknown" | "limited"; retryAt?: Date; limitedUntil?: Date; timeline?: Found[] | "down" } = {}) {
  const sent: { accessToken: string; text: string; attempt: string }[] = [];
  const looked: { accessToken: string; userId: string; since: Date }[] = [];
  const api: XApi = {
    async publish({ accessToken, text, attempt }) {
      sent.push({ accessToken, text, attempt });
      if (opts.fail === "rejected") throw new XRejected(403, "You are not allowed to create a Tweet with duplicate content.", { kind: "duplicate" });
      if (opts.fail === "unauthorized") throw new XRejected(401, "Unauthorized");
      if (opts.fail === "unknown") throw new XUnknown("X did not answer.");
      if (opts.fail === "limited") throw new XRejected(429, "Too Many Requests", { kind: "rate_limited", retryAt: opts.retryAt ?? null });
      return { id: `19000000000000000${String(sent.length).padStart(2, "0")}`, limitedUntil: opts.limitedUntil ?? null };
    },
    async recentPosts(args) {
      looked.push(args);
      if (opts.timeline === "down") throw new XUnknown("X did not answer.");
      return opts.timeline ?? [];
    },
  };
  return Object.assign(api, { sent, looked, opts });
}
