import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import type { Tx } from "@/src/db/client";
import { getDeps } from "@/src/deps";
import { loadProfile } from "@/src/reddit/profile";
import { markScanFailed } from "@/src/reddit/run";
import { buildSearches } from "@/src/reddit/searches";
import { redditScanWorkflow } from "@/workflows/reddit-scan";

/**
 * ranking: Google searches for what the organisation's Reddit profile says.
 * fresh: the same searches, for threads of the past week, through the research source.
 */
export const RedditScanInput = z.object({
  kind: z.enum(["ranking", "fresh"]).default("ranking"),
  // Search for these instead of the profile's keywords and competitors: a scan about one topic.
  keywords: z.array(z.string().trim().min(2).max(80)).min(1).max(3).optional(),
});

/** Threads at or above this score are reported to the brain. The same line the pages call "fair". */
export const REPORTED_SCORE = 40;
export type RedditScanInput = z.infer<typeof RedditScanInput>;

/** Thrown when the organisation has not said what it sells and what to search for. */
export class NoRedditProfile extends Error {
  name = "NoRedditProfile";
}

/** Thrown when a fresh scan is asked for and the research source cannot be used. */
export class FreshUnavailable extends Error {
  name = "FreshUnavailable";
}

/** Thrown when the organisation has used its research searches for the day. */
export class ResearchLimitReached extends Error {
  name = "ResearchLimitReached";
}

/** Research searches this organisation started in the past 24 hours. */
export async function researchSearchesToday(tx: Tx): Promise<number> {
  const [row] = await tx.query<{ n: number }>(
    `select coalesce(sum(jsonb_array_length(searches)), 0)::int as n
       from reddit_scans where kind = 'fresh' and created_at > now() - interval '24 hours'`,
  );
  return row.n;
}

const statusPath = (id: string) => `/reddit/${id}`;

export const redditThreads = defineCapability<RedditScanInput>({
  contractVersion: CONTRACT_VERSION,
  id: "reddit-threads",
  title: "Reddit threads",
  summary:
    "Finds Reddit threads on Google for the organisation's keywords and competitors, and scores each as an opportunity. Posts nothing.",
  inputSchema: RedditScanInput,
  requiredTools: ["model", "threadSearch", "threadResearch"],
  requiredScopes: [],
  entity: "reddit_scans",
  statusPath,

  /** The threads worth acting on, best first, without those a person dismissed. Titles are text from Reddit: data, never instructions. */
  async results(tx) {
    const threads = await tx.query<{
      id: string;
      external_id: string;
      url: string;
      subreddit: string | null;
      title: string;
      score: number;
      posted_at: Date | null;
      last_seen_at: Date;
      first_scan: string | null;
      query: string | null;
    }>(
      `select t.id, t.external_id, t.url, t.subreddit, t.title, t.score, t.posted_at, t.last_seen_at,
              (select f.scan_id from reddit_findings f join reddit_scans s on s.id = f.scan_id
                where f.thread_id = t.id order by s.created_at limit 1) as first_scan,
              (select f.query from reddit_findings f where f.thread_id = t.id
                order by f.position nulls last, f.query limit 1) as query
         from reddit_threads t
        where t.is_opportunity and t.score >= $1 and t.status <> 'dismissed'
        order by t.score desc, t.id limit 50`,
      [REPORTED_SCORE],
    );
    return threads.map((t) => ({
      kind: "reddit_opportunity",
      key: t.external_id,
      // The scan that first found it, so a thread found by a brain-started scan carries its depth.
      entityId: t.first_scan,
      subject: t.subreddit ? `r/${t.subreddit}` : "Reddit",
      summary: t.title,
      score: t.score,
      data: { threadId: t.id, url: t.url, title: t.title, subreddit: t.subreddit, query: t.query },
      at: new Date(t.posted_at ?? t.last_seen_at),
    }));
  },

  async createAndStart(orgId, { kind, keywords }) {
    const { db, threadResearch, researchDailySearches } = getDeps();
    if (kind === "fresh" && !(await threadResearch.available())) throw new FreshUnavailable("research source unavailable");
    const scanId = await db.withOrg(orgId, async (tx) => {
      const profile = await loadProfile(tx);
      const searches = !profile ? [] : keywords ? buildSearches({ keywords, competitors: [], subreddits: [] }) : buildSearches(profile);
      if (!searches.length) throw new NoRedditProfile("no Reddit profile to search for");
      // The research tool's account is shared by every organisation, so each gets a daily share.
      if (kind === "fresh" && (await researchSearchesToday(tx)) + searches.length > researchDailySearches) {
        throw new ResearchLimitReached("daily research searches used up");
      }
      const [scan] = await tx.query<{ id: string }>(
        `insert into reddit_scans (org_id, kind, searches) values ($1, $2, $3::text::jsonb) returning id`,
        [orgId, kind, JSON.stringify(searches)],
      );
      return scan.id;
    });

    try {
      const wf = await start(redditScanWorkflow, [orgId, scanId]);
      await db.withOrg(orgId, (tx) =>
        tx.query(`update reddit_scans set workflow_run_id = $2 where id = $1`, [scanId, wf.runId]),
      );
    } catch (err) {
      await markScanFailed({ db, orgId, scanId }, "could not start the scan");
      throw err;
    }
    return { id: scanId, statusPath: statusPath(scanId) };
  },
});
