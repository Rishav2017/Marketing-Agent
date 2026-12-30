import type { Tx } from "./db/client";

/** Statuses in which a run is still on its way to an article, or waiting for a person. */
export const IN_PROGRESS = ["queued", "researching", "briefing", "drafting", "checking", "awaiting_approval", "publishing"] as const;

/**
 * An article on the same topic that has not finished yet, if there is one.
 * Topics are compared without case or extra spaces. Used to warn a person before
 * they start the same article twice; it never blocks them.
 */
export async function articleInProgress(tx: Tx, topic: string): Promise<{ id: string; topic: string; status: string } | null> {
  const wanted = topic.trim().replace(/\s+/g, " ").toLowerCase();
  if (!wanted) return null;
  const [run] = await tx.query<{ id: string; topic: string; status: string }>(
    `select id, topic, status from runs
      where lower(regexp_replace(btrim(topic), '\\s+', ' ', 'g')) = $1 and status = any($2::text[])
      order by created_at desc limit 1`,
    [wanted, [...IN_PROGRESS]],
  );
  return run ?? null;
}
