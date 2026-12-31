import { PostRejected, PostUnknown, type Simulation } from "../social/publish";

/**
 * The one thing Markie does on X: publish a text post as the account that connected.
 * Replaceable, so tests never reach X.
 */
export type XApi = {
  /** `attempt` identifies one press of the button; X uses it to drop a repeat of the same request. */
  publish(args: { accessToken: string; text: string; attempt: string }): Promise<{ id: string }>;
};

/** X said no. Nothing was posted, so trying again later is safe. A 401 means the person has to connect again. */
export class XRejected extends PostRejected {
  constructor(status: number, message: string) {
    super(status, message, status === 401);
  }
}

/** No clear answer (timeout, network, server error): the post may or may not be on X. */
export class XUnknown extends PostUnknown {}

/** Where a post can be seen. The address shape is X's usual one; the API docs do not spell it out. */
export const postUrl = (username: string, id: string) => `https://x.com/${username}/status/${id}`;

/** X API v2 "Create Post": POST /2/tweets with the text, answered with 201 and the post's id. */
export function createXApi(doFetch: typeof fetch = fetch): XApi {
  return {
    async publish({ accessToken, text, attempt }) {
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
      const body = (await res.json().catch(() => ({}))) as { data?: { id?: unknown }; detail?: unknown; title?: unknown; errors?: { message?: unknown }[] };
      if (!res.ok) {
        if (res.status === 429) throw new XRejected(429, "X’s limit for posting was reached. Try again later.");
        // X's own words, kept short. They never contain the token.
        const said = [body.detail, body.errors?.[0]?.message, body.title].find((v): v is string => typeof v === "string" && v.length > 0);
        throw new XRejected(res.status, said ? said.slice(0, 200) : `X refused the post (${res.status}).`);
      }
      const id = body.data?.id;
      // Accepted, but without an id we can read: it is posted, the link is just not known.
      if (typeof id !== "string" || !/^\d{1,30}$/.test(id)) throw new XUnknown("X accepted the post but did not say where it is.");
      return { id };
    },
  };
}

/** Practice mode: behaves like X and sends nothing anywhere. It makes no network request at all. */
export function createPracticeXApi(simulate: Simulation = "success"): XApi {
  return {
    async publish() {
      if (simulate === "refused") throw new XRejected(403, "Practice: X would have refused this post");
      if (simulate === "no-answer") throw new XUnknown("Practice: X did not answer.");
      return { id: String(Date.now()) };
    },
  };
}

/** For tests: records what was sent and answers as told. */
export function createStubXApi(opts: { fail?: "rejected" | "unauthorized" | "unknown" } = {}) {
  const sent: { accessToken: string; text: string; attempt: string }[] = [];
  const api: XApi = {
    async publish(args) {
      sent.push(args);
      if (opts.fail === "rejected") throw new XRejected(403, "You are not allowed to create a Tweet with duplicate content.");
      if (opts.fail === "unauthorized") throw new XRejected(401, "Unauthorized");
      if (opts.fail === "unknown") throw new XUnknown("X did not answer.");
      return { id: `19000000000000000${String(sent.length).padStart(2, "0")}` };
    },
  };
  return Object.assign(api, { sent });
}
