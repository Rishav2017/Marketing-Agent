import { citeTrend, CLICK_WINDOW_DAYS, loadOutcomeSignals, MOVED_PLACES, type OutcomeSignals } from "../brain/outcomes";
import type { Tx } from "../db/client";

/**
 * Campaign memory: one line per thing that went out, with a verdict on how it went.
 * Code builds it from outcomes with fixed thresholds; no model writes or judges anything here.
 * The writing steps read the stored lines (loadPast), so nothing is worked out again per run.
 */
export const MEMORY_CHANNELS = ["seo", "linkedin", "facebook", "x"] as const;
export type MemoryChannel = (typeof MEMORY_CHANNELS)[number];
export type Verdict = "worked" | "flopped" | "mixed" | "early";
export const VERDICT_LABELS: Record<Verdict, string> = { worked: "Worked", flopped: "Flopped", mixed: "Mixed", early: "Too early to say" };

export type MemoryEntry = {
  artifactType: "article" | "linkedin_post" | "facebook_post" | "x_post";
  artifactId: string;
  channel: MemoryChannel;
  subject: string;
  keyword: string | null;
  tone: string | null;
  day: string;
  verdict: Verdict;
  evidence: string;
};

/** How many lines of each verdict a writing step is given. */
export const PAST_PER_VERDICT = 5;
const DAY = 86_400_000;
const POSTS = [
  { type: "linkedin_post", table: "linkedin_posts", channel: "linkedin" },
  { type: "facebook_post", table: "facebook_posts", channel: "facebook" },
  { type: "x_post", table: "x_posts", channel: "x" },
] as const;
/** One line, no control characters, capped: a subject can come from a suggestion made from a web page. */
const line = (s: string, max: number) => s.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * How an article went, from its own outcomes:
 * - worked: a tracked keyword gained MOVED_PLACES or more, or its clicks from search are above the organisation's median;
 * - flopped: a tracked keyword lost MOVED_PLACES or more, or it has no clicks from search CLICK_WINDOW_DAYS after
 *   publication while the organisation's other articles do have click data;
 * - mixed: both; early: neither yet.
 */
export function articleVerdict(runId: string, publishedDay: string, signals: OutcomeSignals, now: Date): { verdict: Verdict; evidence: string } {
  const good: string[] = [];
  const bad: string[] = [];
  for (const t of signals.trends) {
    if (t.runId !== runId) continue;
    if (t.gained >= MOVED_PLACES) good.push(`"${t.keyword}" climbed from ${citeTrend(t)}`);
    else if (t.gained <= -MOVED_PLACES) bad.push(`"${t.keyword}" slipped from ${citeTrend(t)}`);
  }
  const clicks = signals.clicks.get(runId);
  if (signals.medianClicks !== null && clicks !== undefined && clicks > signals.medianClicks) {
    good.push(`${clicks} clicks from search in ${CLICK_WINDOW_DAYS} days, above your median of ${signals.medianClicks}`);
  }
  const oldEnough = now.getTime() - Date.parse(publishedDay) >= CLICK_WINDOW_DAYS * DAY;
  // No row is only "no clicks" when click data is being collected at all.
  if (oldEnough && signals.clicks.size > 0 && (clicks ?? 0) === 0) bad.push(`no clicks from search in the last ${CLICK_WINDOW_DAYS} days`);

  const verdict: Verdict = good.length && bad.length ? "mixed" : good.length ? "worked" : bad.length ? "flopped" : "early";
  return { verdict, evidence: line([...good, ...bad].join("; ") || "Not enough measurements yet.", 400) };
}

/**
 * Rebuilds the organisation's memory from its outcomes. Reads only Markie's own tables, calls
 * nothing outside and no model, and can be run any number of times: each line replaces itself.
 */
export async function refreshMemory(tx: Tx, orgId: string, now: Date, signals?: OutcomeSignals): Promise<number> {
  const s = signals ?? (await loadOutcomeSignals(tx, now));
  const out = await tx.query<{ artifact_type: MemoryEntry["artifactType"]; artifact_id: string; day: string }>(
    `select artifact_type, artifact_id, to_char(min(day), 'YYYY-MM-DD') as day from outcomes
      where metric = 'published' and attribution = 'matched' and artifact_type in ('article', 'linkedin_post', 'facebook_post', 'x_post')
      group by artifact_type, artifact_id`,
  );
  const ids = (type: string) => out.filter((o) => o.artifact_type === type).map((o) => o.artifact_id);
  const dayOf = new Map(out.map((o) => [`${o.artifact_type}:${o.artifact_id}`, o.day]));
  const entries: MemoryEntry[] = [];

  const runs = await tx.query<{ id: string; topic: string; keyword: string }>(`select id::text as id, topic, keyword from runs where id::text = any($1::text[])`, [ids("article")]);
  for (const r of runs) {
    const day = dayOf.get(`article:${r.id}`)!;
    entries.push({ artifactType: "article", artifactId: r.id, channel: "seo", subject: line(r.topic, 200), keyword: line(r.keyword, 200), tone: null, day, ...articleVerdict(r.id, day, s, now) });
  }
  for (const { type, table, channel } of POSTS) {
    const posts = await tx.query<{ id: string; angle: string; tone: string }>(`select id::text as id, angle, tone from ${table} where id::text = any($1::text[])`, [ids(type)]);
    for (const p of posts) {
      // Nothing reads a post's reach or reactions yet, so a post can only be listed.
      entries.push({ artifactType: type, artifactId: p.id, channel, subject: line(p.angle, 200), keyword: null, tone: line(p.tone, 60), day: dayOf.get(`${type}:${p.id}`)!, verdict: "early", evidence: "Reach and reactions are not collected yet." });
    }
  }

  for (const e of entries) {
    await tx.query(
      `insert into campaign_memory (org_id, artifact_type, artifact_id, channel, subject, keyword, tone, happened_on, verdict, evidence)
       values ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10)
       on conflict (org_id, artifact_type, artifact_id) do update set
         channel = excluded.channel, subject = excluded.subject, keyword = excluded.keyword, tone = excluded.tone,
         happened_on = excluded.happened_on, verdict = excluded.verdict, evidence = excluded.evidence, updated_at = now()`,
      [orgId, e.artifactType, e.artifactId, e.channel, e.subject, e.keyword, e.tone, e.day, e.verdict, e.evidence],
    );
  }
  return entries.length;
}

type Row = { artifact_type: MemoryEntry["artifactType"]; artifact_id: string; channel: MemoryChannel; subject: string; keyword: string | null; tone: string | null; day: string; verdict: Verdict; evidence: string };
const COLUMNS = `artifact_type, artifact_id, channel, subject, keyword, tone, to_char(happened_on, 'YYYY-MM-DD') as day, verdict, evidence`;
const entry = (r: Row): MemoryEntry => ({ artifactType: r.artifact_type, artifactId: r.artifact_id, channel: r.channel, subject: r.subject, keyword: r.keyword, tone: r.tone, day: r.day, verdict: r.verdict, evidence: r.evidence });

/** The stored memory, newest first. For the Context page. */
export async function listMemory(tx: Tx, limit = 50): Promise<MemoryEntry[]> {
  return (await tx.query<Row>(`select ${COLUMNS} from campaign_memory order by happened_on desc, artifact_id limit $1`, [limit])).map(entry);
}

/** What a writing step is told about earlier work on its channel: short lines, newest first. */
export type Past = { worked: string[]; flopped: string[] };

export async function loadPast(tx: Tx, channel: MemoryChannel): Promise<Past | null> {
  const of = async (verdict: Verdict) =>
    (
      await tx.query<Row>(`select ${COLUMNS} from campaign_memory where channel = $1 and verdict = $2 order by happened_on desc, artifact_id limit $3`, [channel, verdict, PAST_PER_VERDICT])
      // An article is named by its keyword only: its topic can come from a suggestion made from a
      // web page, and a writing step is given nothing that did. A post's angle is the organisation's own.
    ).map((r) => `${r.keyword ?? r.subject}: ${r.evidence}`);
  const past = { worked: await of("worked"), flopped: await of("flopped") };
  return past.worked.length + past.flopped.length ? past : null;
}
