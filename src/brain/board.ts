import { z } from "zod";
import type { Capability } from "../capability";
import type { Tx } from "../db/client";

/**
 * The results board: what every agent has produced, in one shape. The brain plans
 * from this table only. It never reads a web page, a thread or an agent's own tables.
 */
export type BoardResult = {
  id: string;
  capability: string;
  kind: string;
  key: string;
  entityId: string | null;
  subject: string;
  summary: string;
  score: number | null;
  data: Record<string, unknown>;
  depth: number;
  at: Date;
};

const clip = (max: number) => z.string().transform((s) => s.replace(/[\p{Cc}\u2028\u2029]/gu, " ").trim().slice(0, max));

/** What an agent reports is checked and cut to size before it goes on the board. */
const Reported = z.object({
  kind: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
  key: z.string().min(1).max(500),
  entityId: z.guid().nullable(),
  subject: clip(300),
  summary: clip(300),
  score: z.number().int().min(0).max(100).nullable(),
  data: z.record(z.string(), z.unknown()),
  at: z.date(),
});

/**
 * Brings the board in step with what the agents report now: new results are added,
 * known ones updated, and those no longer reported are marked gone. A result's depth
 * is one more than the proposal that started the work it came from, or 0.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each capability has its own input type
export async function refreshBoard(tx: Tx, orgId: string, capabilities: readonly Capability<any>[]): Promise<void> {
  for (const capability of capabilities) {
    if (!capability.results) continue;
    const keys: string[] = [];
    for (const raw of await capability.results(tx)) {
      const parsed = Reported.safeParse(raw);
      if (!parsed.success) continue; // A malformed result is dropped, never stored half-checked.
      const r = parsed.data;
      // A kind has no colon in it, so the pair cannot be mistaken for another.
      keys.push(`${r.kind}:${r.key}`);
      await tx.query(
        `insert into agent_results (org_id, capability, kind, key, entity_id, subject, summary, score, data, happened_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::text::jsonb, $10)
         on conflict (org_id, capability, kind, key) do update set
           entity_id = excluded.entity_id, subject = excluded.subject, summary = excluded.summary, score = excluded.score,
           data = excluded.data, happened_at = excluded.happened_at, updated_at = now(), gone_at = null`,
        [orgId, capability.id, r.kind, r.key, r.entityId, r.subject, r.summary, r.score, JSON.stringify(r.data), r.at.toISOString()],
      );
    }
    await tx.query(
      `update agent_results set gone_at = now()
        where capability = $1 and gone_at is null and not ((kind || ':' || key) = any($2::text[]))`,
      [capability.id, keys],
    );
  }
  await tx.query(
    `update agent_results r
        set depth = coalesce((select max(p.depth) + 1 from brain_proposals p where p.started_entity_id = r.entity_id), 0)
      where r.gone_at is null`,
  );
}

export async function loadBoard(tx: Tx): Promise<BoardResult[]> {
  const rows = await tx.query<{
    id: string;
    capability: string;
    kind: string;
    key: string;
    entity_id: string | null;
    subject: string;
    summary: string;
    score: number | null;
    data: Record<string, unknown>;
    depth: number;
    happened_at: Date;
  }>(
    `select id, capability, kind, key, entity_id, subject, summary, score, data, depth, happened_at
       from agent_results where gone_at is null order by happened_at desc, id`,
  );
  return rows.map((r) => ({
    id: r.id,
    capability: r.capability,
    kind: r.kind,
    key: r.key,
    entityId: r.entity_id,
    subject: r.subject,
    summary: r.summary,
    score: r.score,
    data: r.data,
    depth: r.depth,
    at: new Date(r.happened_at),
  }));
}
