import type { Db } from "../db/client";
import { recordFailure, recordSuccess, loadConnection, tokenFor } from "../research/connection";
import { ResearchToolError, type Fetch } from "../research/http";
import { argumentsFor, chooseSearch, failureIn, readResults, type SearchCall } from "../research/matching";
import { McpClient, SignInNeeded } from "../research/mcp";
import { SignInFailed } from "../research/signin";

/**
 * THE CONTRACT for a source of recent Reddit threads.
 *
 * To plug in your own source (a self-hosted server that is not MCP, another vendor,
 * a direct Reddit API client): write a function that returns a ThreadResearch, add it
 * to `createThreadResearch` below under "custom", and set MARKIE_THREAD_SOURCE=custom.
 * Nothing else in the app changes. See docs/AGENT_STANDARD.md, "A replaceable tool".
 *
 * A source only finds threads. The scan itself keeps Reddit thread links only, strips
 * usernames, drops what is too old, and treats every returned text as data. A source
 * must never return authors, and must never do anything but read.
 */
export type ResearchQuery = {
  /** Plain search words, without "site:" or the word "reddit". */
  terms: string;
  /** Search inside this subreddit only, or null for all of Reddit. */
  subreddit: string | null;
  period: "day" | "week";
  limit: number;
};

export type ResearchHit = { url: string; title: string; snippet: string; postedAt: Date | null };

export type ThreadResearch = {
  /** Shown to admins, e.g. "mcp". */
  id: string;
  /** Whether a scan can use it right now. Must not throw. */
  available(): Promise<boolean>;
  /** Throws ResearchUnavailable when it cannot be used, any other error when one search fails. */
  search(query: ResearchQuery): Promise<ResearchHit[]>;
};

/** The source cannot be used at all right now. The message is for admins, never for customers. */
export class ResearchUnavailable extends Error {
  name = "ResearchUnavailable";
}
// Compared by name: a workflow step may hold a separately bundled copy of this module.
export const isResearchUnavailable = (err: unknown) => (err as Error)?.name === "ResearchUnavailable";

/** No source configured: "new threads" scans are not offered. */
export function createNoThreadResearch(): ThreadResearch {
  return {
    id: "off",
    available: async () => false,
    search: async () => {
      throw new ResearchUnavailable("No research source is configured (MARKIE_THREAD_SOURCE).");
    },
  };
}

/** Fake results, the same for the same query, with dates, an old thread and an author to drop. */
export function createStubThreadResearch(opts: { unavailable?: boolean; now?: () => Date } = {}): ThreadResearch & { calls: ResearchQuery[] } {
  const calls: ResearchQuery[] = [];
  const id = (s: string) => "r" + s.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 6);
  return {
    id: "stub",
    calls,
    available: async () => !opts.unavailable,
    async search(query) {
      calls.push(query);
      if (opts.unavailable) throw new ResearchUnavailable("stub source is switched off");
      const now = (opts.now?.() ?? new Date()).getTime();
      const sub = query.subreddit ?? "smallbusiness";
      return [
        {
          url: `https://www.reddit.com/r/${sub}/comments/${id(query.terms + (query.subreddit ?? ""))}1/new_question/`,
          title: `New: what do you use for ${query.terms.slice(0, 40)}?`,
          snippet: "u/fresh_poster asks: we just outgrew our current tool, what should we move to?",
          postedAt: new Date(now - 2 * 86_400_000),
        },
        {
          url: "https://www.reddit.com/r/startups/comments/oldone1/years_ago/",
          title: "An old thread the source returned anyway",
          snippet: "",
          postedAt: new Date(now - 400 * 86_400_000),
        },
        { url: "https://example.com/not-reddit", title: "Not on Reddit", snippet: "", postedAt: null },
      ];
    },
  };
}

const TIMEOUT_MS = 30_000;
// More than Google's ten: these tools give no second page.
export const RESEARCH_RESULTS = 25;

/**
 * Any server that speaks MCP and has a read-only search: Dialog's hosted server today,
 * a self-hosted one later. Which server, and how to sign in, is the one platform
 * connection that a Markie admin sets up. Only its search is ever called.
 */
export function createMcpThreadResearch(cfg: { db: Db; encryptionKey: string; fetch?: Fetch }): ThreadResearch {
  const { db, encryptionKey: key } = cfg;
  // How to search each address, so the tools are not listed again for every search.
  const known = new Map<string, SearchCall>();

  async function connect(address: string, token: string | null) {
    const client = new McpClient(address, () => token, cfg.fetch);
    await client.start(TIMEOUT_MS);
    let call = known.get(address);
    if (!call) {
      const chosen = chooseSearch(await client.tools(TIMEOUT_MS));
      if (!chosen) throw new ResearchUnavailable("The tool has no read-only search that we can use.");
      known.set(address, (call = chosen));
    }
    return { client, call };
  }

  return {
    id: "mcp",
    async available() {
      const connection = await loadConnection(db, key).catch(() => null);
      return connection?.status === "connected";
    },
    async search(query) {
      const connection = await loadConnection(db, key);
      if (!connection) throw new ResearchUnavailable("No research tool is connected.");
      if (connection.status !== "connected") throw new ResearchUnavailable("The research tool needs a new sign-in.");

      const attempt = async (force: boolean) => {
        const token = await tokenFor(db, key, { force, fetch: cfg.fetch });
        const { client, call } = await connect(connection.address, token);
        const answer = await client.call(call.tool, argumentsFor(call, query), TIMEOUT_MS);
        const failure = failureIn(answer);
        if (failure) throw new ResearchToolError(`Its search failed: ${failure}`, true);
        return readResults(answer, query.limit);
      };

      try {
        let hits;
        try {
          hits = await attempt(false);
        } catch (err) {
          // The token was refused: get a new one once, if this sign-in can.
          if (!(err instanceof SignInNeeded) || connection.auth !== "oauth") throw err;
          hits = await attempt(true);
        }
        await recordSuccess(db);
        return hits;
      } catch (err) {
        if (err instanceof SignInNeeded || err instanceof SignInFailed) {
          await recordFailure(db, "The sign-in has ended. Sign in again.", true);
          throw new ResearchUnavailable("The research tool needs a new sign-in.");
        }
        if (isResearchUnavailable(err)) {
          await recordFailure(db, (err as Error).message, false);
          throw err;
        }
        // Only messages we wrote ourselves are stored. Anything else might quote the tool.
        await recordFailure(db, err instanceof ResearchToolError ? err.message : "A search failed unexpectedly.", false);
        throw err;
      }
    },
  };
}

/**
 * Where your own source goes. Replace the body with a call to it; keep to the contract
 * at the top of this file. tests/thread-research.test.ts has checks any source must pass.
 */
export function createCustomThreadResearch(): ThreadResearch {
  return {
    id: "custom",
    available: async () => false,
    search: async () => {
      throw new ResearchUnavailable("MARKIE_THREAD_SOURCE=custom, but no custom source has been written yet.");
    },
  };
}

export type ThreadSourceKind = "off" | "stub" | "mcp" | "custom";

export function createThreadResearch(kind: ThreadSourceKind, cfg: { db: Db; encryptionKey?: string }): ThreadResearch {
  switch (kind) {
    case "stub":
      return createStubThreadResearch();
    case "mcp":
      if (!cfg.encryptionKey) throw new Error("MARKIE_ENCRYPTION_KEY is required when MARKIE_THREAD_SOURCE=mcp");
      return createMcpThreadResearch({ db: cfg.db, encryptionKey: cfg.encryptionKey });
    case "custom":
      return createCustomThreadResearch();
    default:
      return createNoThreadResearch();
  }
}
