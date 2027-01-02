import type { Tx } from "../db/client";
import { RunSource, type Draft } from "../schemas";
import { renderMarkdown } from "./draft";

/**
 * The internal link from a supporting article to the article it supports.
 *
 * It is written by code, never by the model: the address comes from this organisation's own
 * publications and the title from its own run. The draft's blocks are not touched, so the
 * claim check and the grounding rules see exactly what the model wrote. The link is one line
 * at the end of the body, which is what the reviewer reads and approves and what is published.
 */
export type SupportLink = { runId: string; url: string; title: string };

const LABEL = "Related reading";

/** The published article this run supports, if it was started as a supporting article and that article is live. */
export async function loadSupportLink(tx: Tx, runId: string): Promise<SupportLink | null> {
  const [run] = await tx.query<{ source: unknown }>(`select source from runs where id = $1`, [runId]);
  const source = RunSource.safeParse(run?.source);
  if (!source.success || source.data.kind !== "supporting_article" || source.data.runId === runId) return null;
  // Row-level security limits this to the organisation's own articles.
  const [target] = await tx.query<{ url: string; topic: string }>(
    `select p.url, r.topic from publications p join runs r on r.id = p.run_id
      where p.run_id = $1 and r.status = 'published' order by p.published_at desc limit 1`,
    [source.data.runId],
  );
  if (!target || !URL.canParse(target.url)) return null;
  const url = new URL(target.url);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  // Nothing in the title or the address may end the Markdown link early or start another.
  const title = target.topic.replace(/[\[\]()<>\\`*_\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 150);
  if (!title) return null;
  return { runId: source.data.runId, url: url.href.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/g, "%20"), title };
}

/**
 * The draft with its body rendered from its blocks, plus the link line when there is one.
 * Always starts from the blocks, so applying it again (a revision, a retry) never adds a second line.
 */
export function withSupportLink(draft: Draft, link: SupportLink | null): Draft {
  if (!draft.blocks) return draft;
  const body = renderMarkdown(draft.blocks);
  if (!link) return { ...draft, bodyMarkdown: body, supports: undefined };
  return { ...draft, bodyMarkdown: `${body}\n\n${LABEL}: [${link.title}](${link.url})`, supports: link };
}
