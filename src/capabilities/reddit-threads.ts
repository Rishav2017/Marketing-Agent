import { start } from "workflow/api";
import { z } from "zod";
import { CONTRACT_VERSION, defineCapability } from "@/src/capability";
import { getDeps } from "@/src/deps";
import { loadProfile } from "@/src/reddit/profile";
import { markScanFailed } from "@/src/reddit/run";
import { buildSearches } from "@/src/reddit/searches";
import { redditScanWorkflow } from "@/workflows/reddit-scan";

/** Nothing to choose yet: a scan searches for what the organisation's Reddit profile says. */
export const RedditScanInput = z.object({});
export type RedditScanInput = z.infer<typeof RedditScanInput>;

/** Thrown when the organisation has not said what it sells and what to search for. */
export class NoRedditProfile extends Error {
  name = "NoRedditProfile";
}

const statusPath = (id: string) => `/reddit/${id}`;

export const redditThreads = defineCapability<RedditScanInput>({
  contractVersion: CONTRACT_VERSION,
  id: "reddit-threads",
  title: "Reddit threads",
  summary:
    "Finds Reddit threads on Google for the organisation's keywords and competitors, and scores each as an opportunity. Posts nothing.",
  inputSchema: RedditScanInput,
  requiredTools: ["model", "threadSearch"],
  requiredScopes: [],
  entity: "reddit_scans",
  statusPath,

  async createAndStart(orgId) {
    const { db } = getDeps();
    const scanId = await db.withOrg(orgId, async (tx) => {
      const profile = await loadProfile(tx);
      const searches = profile ? buildSearches(profile) : [];
      if (!searches.length) throw new NoRedditProfile("no Reddit profile to search for");
      const [scan] = await tx.query<{ id: string }>(
        `insert into reddit_scans (org_id, searches) values ($1, $2::text::jsonb) returning id`,
        [orgId, JSON.stringify(searches)],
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
