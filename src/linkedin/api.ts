/**
 * The one thing Markie does on LinkedIn: publish a text post as the member who connected.
 * Replaceable, so tests never reach LinkedIn.
 */
export type LinkedInApi = {
  publish(args: { accessToken: string; memberSub: string; text: string }): Promise<{ urn: string }>;
};

/** LinkedIn said no. Nothing was posted, so trying again later is safe. */
export class LinkedInRejected extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
  /** The token is no longer accepted: the person has to connect again. */
  get signInNeeded() {
    return this.status === 401;
  }
}

/** No clear answer (timeout, network, server error): the post may or may not be on LinkedIn. */
export class LinkedInUnknown extends Error {}

/** Where a post can be seen, from the id LinkedIn gave it. */
export const postUrl = (urn: string) => `https://www.linkedin.com/feed/update/${urn}/`;
const URN = /^urn:li:(share|ugcPost):\d{1,30}$/;

/** LinkedIn's documented endpoint for the self-serve "Share on LinkedIn" product. The text is sent as plain text. */
export function createLinkedInApi(doFetch: typeof fetch = fetch): LinkedInApi {
  return {
    async publish({ accessToken, memberSub, text }) {
      let res: Response;
      try {
        res = await doFetch("https://api.linkedin.com/v2/ugcPosts", {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
            "x-restli-protocol-version": "2.0.0",
          },
          body: JSON.stringify({
            author: `urn:li:person:${memberSub}`,
            lifecycleState: "PUBLISHED",
            specificContent: {
              "com.linkedin.ugc.ShareContent": { shareCommentary: { text }, shareMediaCategory: "NONE" },
            },
            visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
          }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        // The request may have reached LinkedIn before the connection failed.
        throw new LinkedInUnknown("LinkedIn did not answer.");
      }
      if (res.status >= 500) throw new LinkedInUnknown(`LinkedIn answered with an error (${res.status}).`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: unknown };
        // LinkedIn's own message, kept short. It never contains the token.
        const said = typeof body.message === "string" ? body.message.slice(0, 200) : "";
        throw new LinkedInRejected(res.status, said || `LinkedIn refused the post (${res.status}).`);
      }
      const urn = res.headers.get("x-restli-id") ?? ((await res.json().catch(() => ({}))) as { id?: string }).id ?? "";
      // Accepted, but without an id we can read: it is posted, the link is just not known.
      if (!URN.test(urn)) throw new LinkedInUnknown("LinkedIn accepted the post but did not say where it is.");
      return { urn };
    },
  };
}

export const SIMULATIONS = ["success", "refused", "no-answer"] as const;
export type Simulation = (typeof SIMULATIONS)[number];
export const isSimulation = (v: unknown): v is Simulation => (SIMULATIONS as readonly unknown[]).includes(v);

/**
 * Practice mode: behaves like LinkedIn and sends nothing anywhere. It makes no
 * network request at all, whatever token or text it is given.
 */
export function createPracticeLinkedInApi(simulate: Simulation = "success"): LinkedInApi {
  return {
    async publish() {
      if (simulate === "refused") throw new LinkedInRejected(422, "Practice: LinkedIn would have refused this post");
      if (simulate === "no-answer") throw new LinkedInUnknown("Practice: LinkedIn did not answer.");
      return { urn: `urn:li:share:${Date.now()}` };
    },
  };
}

/** For tests: records what was sent and answers as told. */
export function createStubLinkedInApi(opts: { fail?: "rejected" | "unauthorized" | "unknown" } = {}) {
  const sent: { memberSub: string; text: string }[] = [];
  const api: LinkedInApi = {
    async publish({ memberSub, text }) {
      sent.push({ memberSub, text });
      if (opts.fail === "rejected") throw new LinkedInRejected(422, "Content is a duplicate of a recent post");
      if (opts.fail === "unauthorized") throw new LinkedInRejected(401, "The token has expired");
      if (opts.fail === "unknown") throw new LinkedInUnknown("LinkedIn did not answer.");
      return { urn: `urn:li:share:70000000000000000${String(sent.length).padStart(2, "0")}` };
    },
  };
  return Object.assign(api, { sent });
}
