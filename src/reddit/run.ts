import type { LanguageModel } from "ai";
import { REDDIT_SCAN_SUBJECT, type Limits, type Prices } from "../budget";
import type { Db, Tx } from "../db/client";
import { runNode } from "../run-node";
import { isResearchUnavailable, RESEARCH_RESULTS, type ThreadResearch } from "../tools/thread-research";
import type { ThreadSearch } from "../tools/thread-search";
import { assessThread, SCORING_PROMPT_VERSION } from "./assess";
import { parseThreadLink } from "./links";
import { audienceOf } from "../brand/brand";
import { loadStrategy } from "../strategy/strategy";
import { loadProfile } from "./profile";
import { scoreThread, ThreadAssessment } from "./scoring";
import { readQuery, type Search } from "./searches";
import { tidy } from "./text";

/** Most threads one scan asks the model about. One model call each. */
export const MAX_SCORED = 30;
/** This many ratings failing in a row means the model is down, not that the threads are odd. */
export const MAX_FAILURES_IN_A_ROW = 3;

type Ctx = {
  db: Db;
  model: LanguageModel;
  threadSearch: ThreadSearch;
  threadResearch: ThreadResearch;
  limits: Limits;
  prices: Prices;
  orgId: string;
  scanId: string;
};

export type ScanKind = "ranking" | "fresh";
/** A "new threads" scan keeps threads from the past week. A tool may count its days a little differently. */
const FRESH_WINDOW_MS = 7 * 86_400_000 + 6 * 3_600_000;
/** Shown to customers when the shared research tool cannot be used. The real reason is for admins. */
export const FRESH_UNAVAILABLE = "New-thread scans are temporarily unavailable. Ranking scans still work.";

const scanOf = async (tx: Tx, scanId: string) => {
  const [scan] = await tx.query<{ searches: Search[]; kind: ScanKind }>(
    `select searches, kind from reddit_scans where id = $1`,
    [scanId],
  );
  if (!scan) throw new Error(`reddit scan ${scanId} not found`);
  return scan;
};
const searchesOf = async (tx: Tx, scanId: string) => (await scanOf(tx, scanId)).searches;

/** Marks the scan as searching and says how many searches it has. */
export async function beginScan({ db, orgId, scanId }: Ctx): Promise<number> {
  return db.withOrg(orgId, async (tx) => {
    const searches = await searchesOf(tx, scanId);
    await tx.query(`update reddit_scans set status = 'searching', updated_at = now() where id = $1 and status <> 'stopped'`, [scanId]);
    return searches.length;
  });
}

/**
 * Runs one of the scan's searches and stores the Reddit threads in it. Anything
 * that is not a link to a thread is dropped. A search that fails twice is counted
 * and skipped, so one bad search does not lose the others.
 *
 * A ranking scan searches Google, and a place there is a ranking. A fresh scan asks the
 * research source for threads of the past week: those come with a date and no ranking.
 */
export async function runSearch({ db, threadSearch, threadResearch, orgId, scanId }: Ctx, index: number, now = new Date()): Promise<void> {
  const scan = await db.withOrg(orgId, (tx) => scanOf(tx, scanId));
  const search = scan.searches[index];
  if (!search) return;
  const fresh = scan.kind === "fresh";

  const once = async (): Promise<{ url: string; title: string; snippet: string; position: number | null; postedAt: Date | null }[]> => {
    if (!fresh) return (await threadSearch.search(search.query)).map((hit) => ({ ...hit, postedAt: null }));
    const found = await threadResearch.search({ ...readQuery(search.query), period: "week", limit: RESEARCH_RESULTS });
    return found
      .filter((hit) => !hit.postedAt || now.getTime() - hit.postedAt.getTime() <= FRESH_WINDOW_MS)
      .map((hit) => ({ ...hit, position: null }));
  };

  let hits;
  try {
    // Trying again helps a search that failed, not a source that cannot be used at all.
    hits = await once().catch((err) => (isResearchUnavailable(err) ? Promise.reject(err) : once()));
  } catch {
    await db.withOrg(orgId, (tx) =>
      tx.query(`update reddit_scans set searches_failed = searches_failed + 1, updated_at = now() where id = $1`, [scanId]),
    );
    return;
  }

  await db.withOrg(orgId, async (tx) => {
    const seen = new Set<string>();
    for (const hit of hits) {
      const link = parseThreadLink(hit.url);
      if (!link || seen.has(link.externalId)) continue;
      seen.add(link.externalId);
      const [thread] = await tx.query<{ id: string }>(
        `insert into reddit_threads (org_id, external_id, url, subreddit, title, snippet, posted_at)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (org_id, external_id) do update set
           last_seen_at = now(), subreddit = coalesce(reddit_threads.subreddit, excluded.subreddit),
           posted_at = coalesce(reddit_threads.posted_at, excluded.posted_at)
         returning id`,
        // Usernames are removed before anything is stored.
        [
          orgId,
          link.externalId,
          link.url,
          link.subreddit,
          tidy(hit.title, 300) || "(no title)",
          tidy(hit.snippet, 500),
          hit.postedAt ? hit.postedAt.toISOString() : null,
        ],
      );
      await tx.query(
        `insert into reddit_findings (org_id, scan_id, thread_id, query, position) values ($1, $2, $3, $4, $5)
         on conflict (scan_id, thread_id, query) do nothing`,
        [orgId, scanId, thread.id, search.query, search.ranks ? hit.position : null],
      );
    }
  });
}

/** After the searches: records how many threads were found. Throws if no search worked at all. */
export async function countThreads({ db, orgId, scanId }: Ctx): Promise<number> {
  return db.withOrg(orgId, async (tx) => {
    const [scan] = await tx.query<{ total: number; failed: number; kind: ScanKind }>(
      `select jsonb_array_length(searches)::int as total, searches_failed as failed, kind from reddit_scans where id = $1`,
      [scanId],
    );
    if (scan.total > 0 && scan.failed >= scan.total) {
      throw new Error(scan.kind === "fresh" ? FRESH_UNAVAILABLE : "None of the searches could be run. Try again later.");
    }
    const [{ n }] = await tx.query<{ n: number }>(
      `select count(distinct thread_id)::int as n from reddit_findings where scan_id = $1`,
      [scanId],
    );
    await tx.query(`update reddit_scans set threads_found = $2, updated_at = now() where id = $1`, [scanId, n]);
    return n;
  });
}

/**
 * Asks the model about the next thread of this scan that has no rating yet,
 * best-ranked first. "done" when none is left, "more" after a rating, "failed" when
 * this thread could not be rated, or the reason the budget gate stopped the scan.
 */
export async function scoreNext(ctx: Ctx): Promise<"more" | "done" | "failed" | string> {
  const { db, orgId, scanId } = ctx;
  const next = await db.withOrg(orgId, async (tx) => {
    const [thread] = await tx.query<{ id: string; subreddit: string | null; title: string; snippet: string }>(
      `select t.id, t.subreddit, t.title, t.snippet
         from reddit_threads t
         join (select thread_id, min(position) as best from reddit_findings where scan_id = $1 group by thread_id) f
           on f.thread_id = t.id
        where t.assessment is null and t.failed_scan_id is distinct from $1
          -- A thread a person dismissed is not worth a model call.
          and t.status <> 'dismissed'
        order by f.best nulls last, t.id
        limit 1`,
      [scanId],
    );
    if (!thread) return null;
    const profile = await loadProfile(tx);
    if (!profile) throw new Error("The Reddit profile was removed while the scan ran.");
    // Who the organisation sells to: the strategy says, or the profile's own line until it does.
    return { thread, profile, audience: audienceOf(await loadStrategy(tx), profile.audience) };
  });
  if (!next) return "done";
  const { thread, profile, audience } = next;

  try {
    const outcome = await runNode(
      {
        db,
        orgId,
        runId: scanId,
        subject: REDDIT_SCAN_SUBJECT,
        prices: ctx.prices,
        // One model call per thread, so the step limit is the thread limit. The cost cap is the usual one.
        limits: { ...ctx.limits, maxModelSteps: MAX_SCORED },
      },
      { name: "score", runStatus: "scoring" },
      async () => {
        const { assessment, usage } = await assessThread(
          {
            name: profile.productName,
            description: profile.description,
            target_audience: audience,
            competitors: profile.competitors,
          },
          { community: thread.subreddit, title: thread.title, snippet: thread.snippet },
          ctx,
        );
        await db.withOrg(orgId, (tx) =>
          tx.query(`update reddit_threads set assessment = $2::text::jsonb, prompt_version = $3 where id = $1`, [
            thread.id,
            JSON.stringify(assessment),
            SCORING_PROMPT_VERSION,
          ]),
        );
        return { artifact: null, usage };
      },
    );
    return outcome.halted ?? "more";
  } catch {
    // An answer that is not in shape, or a model error: leave this thread unrated and go on.
    await db.withOrg(orgId, (tx) =>
      tx.query(`update reddit_threads set failed_scan_id = $2 where id = $1`, [thread.id, scanId]),
    );
    return "failed";
  }
}

/**
 * Computes the score of every thread this scan found, in code, from the stored ratings.
 * A thread's Google position is its best place in this scan's ordinary searches.
 */
async function scoreRated(tx: Tx, scanId: string, now: Date) {
  const threads = await tx.query<{
    id: string;
    assessment: unknown;
    posted_at: Date | null;
    google_position: number | null;
    best: number | null;
  }>(
    `select t.id, t.assessment, t.posted_at, t.google_position, f.best
       from reddit_threads t
       join (select thread_id, min(position) as best from reddit_findings where scan_id = $1 group by thread_id) f
         on f.thread_id = t.id`,
    [scanId],
  );

  let scored = 0;
  let opportunities = 0;
  for (const t of threads) {
    const position = t.best ?? t.google_position;
    const parsed = ThreadAssessment.safeParse(t.assessment);
    if (!parsed.success) {
      await tx.query(`update reddit_threads set google_position = $2 where id = $1`, [t.id, position]);
      continue;
    }
    const score = scoreThread(parsed.data, {
      googlePosition: position,
      postedAt: t.posted_at ? new Date(t.posted_at) : null,
      now,
    });
    scored++;
    if (score.isOpportunity) opportunities++;
    await tx.query(
      `update reddit_threads set google_position = $2, score = $3, is_opportunity = $4, intent_type = $5,
              intent_level = $6, reason = $7, breakdown = $8::text::jsonb, rules_version = $9
        where id = $1`,
      [
        t.id,
        position,
        score.total,
        score.isOpportunity,
        score.intentType,
        score.intentLevel,
        score.reason,
        JSON.stringify(score.breakdown),
        score.rulesVersion,
      ],
    );
  }
  return { threads: threads.length, scored, opportunities, notRated: threads.length - scored };
}

/** Scores what was rated, then closes the scan. A scan a person stopped stays stopped. */
export async function finishScan({ db, orgId, scanId }: Ctx, stoppedEarly: string | null, now = new Date()) {
  return db.withOrg(orgId, async (tx) => {
    const result = await scoreRated(tx, scanId, now);
    await tx.query(
      `update reddit_scans set status = 'completed', threads_found = $2, threads_scored = $3, threads_not_rated = $4,
              stopped_early = $5, completed_at = now(), updated_at = now()
        where id = $1 and status <> 'stopped'`,
      [scanId, result.threads, result.scored, result.notRated, stoppedEarly],
    );
    return result;
  });
}

/**
 * Stop a scan that is still working. Marks it stopped first, so a step that is
 * mid-flight cannot move it on, and scores the threads it had already rated so
 * that work is not lost. Returns the workflow run to cancel, or null if the scan
 * was not running.
 */
export async function stopScan(
  { db, orgId, scanId }: Pick<Ctx, "db" | "orgId" | "scanId">,
  now = new Date(),
): Promise<{ workflowRunId: string | null } | null> {
  return db.withOrg(orgId, async (tx) => {
    const [scan] = await tx.query<{ workflow_run_id: string | null }>(
      `update reddit_scans set status = 'stopped', updated_at = now()
        where id = $1 and status in ('queued', 'searching', 'scoring') returning workflow_run_id`,
      [scanId],
    );
    if (!scan) return null;
    const result = await scoreRated(tx, scanId, now);
    await tx.query(
      `update reddit_scans set threads_found = $2, threads_scored = $3, threads_not_rated = $4, completed_at = now() where id = $1`,
      [scanId, result.threads, result.scored, result.notRated],
    );
    return { workflowRunId: scan.workflow_run_id };
  });
}

export async function markScanFailed({ db, orgId, scanId }: Pick<Ctx, "db" | "orgId" | "scanId">, error: string) {
  await db.withOrg(orgId, (tx) =>
    tx.query(`update reddit_scans set status = 'failed', error = $2, updated_at = now() where id = $1 and status <> 'stopped'`, [scanId, error]),
  );
}
