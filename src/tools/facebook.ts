import { PostRejected, PostUnknown, type Simulation } from "../social/publish";

/**
 * The one thing Markie does on Facebook: publish a text post on the Page that was connected.
 * Replaceable, so tests never reach Facebook.
 */
export type FacebookApi = {
  publish(args: { pageToken: string; pageId: string; text: string }): Promise<{ id: string }>;
};

/** Facebook's code for "this token is no longer accepted". */
const TOKEN_INVALID = 190;

/** Where a post can be seen, from the id Facebook gave it (Facebook documents this form). */
export const postUrl = (id: string) => `https://www.facebook.com/${id}`;
const POST_ID = /^\d{1,30}_\d{1,30}$/;

/** Facebook's documented call for a Page post: POST /{page-id}/feed with the text as `message`. */
export function createFacebookApi(version: string, doFetch: typeof fetch = fetch): FacebookApi {
  return {
    async publish({ pageToken, pageId, text }) {
      if (!/^\d{1,30}$/.test(pageId)) throw new PostRejected(400, "That is not a Facebook Page.");
      let res: Response;
      try {
        res = await doFetch(`https://graph.facebook.com/${version}/${pageId}/feed`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          // The token goes in the body, not the address, so it is not written to anyone's request log.
          body: new URLSearchParams({ message: text, access_token: pageToken }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        // The request may have reached Facebook before the connection failed.
        throw new PostUnknown("Facebook did not answer.");
      }
      if (res.status >= 500) throw new PostUnknown(`Facebook answered with an error (${res.status}).`);
      const body = (await res.json().catch(() => ({}))) as { id?: unknown; error?: { message?: unknown; code?: unknown } };
      if (!res.ok || body.error) {
        // Facebook's own message, kept short. It never contains the token.
        const said = typeof body.error?.message === "string" ? body.error.message.slice(0, 200) : "";
        throw new PostRejected(res.status, said || `Facebook refused the post (${res.status}).`, body.error?.code === TOKEN_INVALID);
      }
      // Accepted, but without an id we can read: it is posted, the link is just not known.
      if (typeof body.id !== "string" || !POST_ID.test(body.id)) throw new PostUnknown("Facebook accepted the post but did not say where it is.");
      return { id: body.id };
    },
  };
}

/**
 * Practice mode: behaves like Facebook and sends nothing anywhere. It makes no
 * network request at all, whatever token or text it is given.
 */
export function createPracticeFacebookApi(simulate: Simulation = "success"): FacebookApi {
  return {
    async publish() {
      if (simulate === "refused") throw new PostRejected(400, "Practice: Facebook would have refused this post");
      if (simulate === "no-answer") throw new PostUnknown("Practice: Facebook did not answer.");
      return { id: `0_${Date.now()}` };
    },
  };
}

/** For tests: records what was sent and answers as told. */
export function createStubFacebookApi(opts: { fail?: "rejected" | "token" | "unknown" } = {}) {
  const sent: { pageId: string; pageToken: string; text: string }[] = [];
  const api: FacebookApi = {
    async publish(args) {
      sent.push(args);
      if (opts.fail === "rejected") throw new PostRejected(400, "Duplicate posts cannot be published consecutively");
      if (opts.fail === "token") throw new PostRejected(400, "Error validating access token", true);
      if (opts.fail === "unknown") throw new PostUnknown("Facebook did not answer.");
      return { id: `${args.pageId}_90000${sent.length}` };
    },
  };
  return Object.assign(api, { sent });
}
