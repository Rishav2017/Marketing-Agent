import type { Db, Tx } from "../db/client";
import type { SeoData } from "../tools/seo-data";

/** How far down Google's results a check looks. Beyond this a keyword counts as not ranking. */
export const SERP_DEPTH = 100;
/** A check older than this is worth running again. */
export const STALE_CHECK_DAYS = 7;

export type TrackedKeyword = {
  id: string;
  domain: string;
  keyword: string;
  /** Latest position, null when not in the results looked at, undefined when never checked. */
  position: number | null | undefined;
  previous: number | null | undefined;
  url: string | null;
  checkedAt: Date | null;
};

const clean = (keyword: string) => keyword.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 100);

/** Adds keywords for a domain, up to the organisation's limit. Returns how many were added and how many did not fit. */
export async function addKeywords(tx: Tx, orgId: string, domain: string, keywords: string[], max: number) {
  const wanted = [...new Set(keywords.map(clean).filter((k) => k.length >= 2))];
  const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from tracked_keywords`);
  let room = max - n;
  let added = 0;
  let skipped = 0;
  for (const keyword of wanted) {
    if (room <= 0) {
      skipped++;
      continue;
    }
    const rows = await tx.query<{ id: string }>(
      `insert into tracked_keywords (org_id, domain, keyword) values ($1, $2, $3)
       on conflict (org_id, domain, keyword) do nothing returning id`,
      [orgId, domain, keyword],
    );
    if (rows.length) {
      added++;
      room--;
    }
  }
  return { added, skipped };
}

export async function removeKeyword(tx: Tx, id: string): Promise<void> {
  await tx.query(`delete from tracked_keywords where id = $1`, [id]);
}

/** Every tracked keyword with its latest position and the one before it. */
export async function listKeywords(tx: Tx): Promise<TrackedKeyword[]> {
  const rows = await tx.query<{
    id: string;
    domain: string;
    keyword: string;
    checks: { position: number | null; url: string | null; checked_at: string }[] | null;
  }>(
    `select k.id, k.domain, k.keyword,
            (select jsonb_agg(p order by p.checked_at desc)
               from (select position, url, checked_at from keyword_positions
                      where keyword_id = k.id order by checked_at desc limit 2) p) as checks
       from tracked_keywords k order by k.domain, k.keyword`,
  );
  return rows.map((r) => {
    const [latest, before] = r.checks ?? [];
    return {
      id: r.id,
      domain: r.domain,
      keyword: r.keyword,
      position: latest ? latest.position : undefined,
      previous: before ? before.position : undefined,
      url: latest?.url ?? null,
      checkedAt: latest ? new Date(latest.checked_at) : null,
    };
  });
}

export type PositionCheck = { id: string; status: string; total: number; checked: number; failed: number; error: string | null; createdAt: Date };
export async function latestCheck(tx: Tx): Promise<PositionCheck | null> {
  const [r] = await tx.query<{ id: string; status: string; keywords_total: number; keywords_checked: number; keywords_failed: number; error: string | null; created_at: Date }>(
    `select id, status, keywords_total, keywords_checked, keywords_failed, error, created_at from position_checks order by created_at desc limit 1`,
  );
  return r ? { id: r.id, status: r.status, total: r.keywords_total, checked: r.keywords_checked, failed: r.keywords_failed, error: r.error, createdAt: new Date(r.created_at) } : null;
}

type Ctx = { db: Db; seoData: SeoData; orgId: string; checkId: string };

/** Marks the check as running and returns the keywords it will look up. */
export async function beginCheck({ db, orgId, checkId }: Ctx): Promise<string[]> {
  return db.withOrg(orgId, async (tx) => {
    const keywords = await tx.query<{ id: string }>(`select id from tracked_keywords order by created_at, id`);
    await tx.query(`update position_checks set status = 'checking', keywords_total = $2 where id = $1`, [checkId, keywords.length]);
    return keywords.map((k) => k.id);
  });
}

const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");
/** True when a result's host is the tracked domain or one of its subdomains. */
export const sameSite = (host: string, domain: string) => bare(host) === bare(domain) || bare(host).endsWith(`.${bare(domain)}`);

/** Looks up one keyword and records where the domain stands. A failed search is counted, not fatal. */
export async function checkKeyword({ db, seoData, orgId, checkId }: Ctx, keywordId: string): Promise<void> {
  const [keyword] = await db.withOrg(orgId, (tx) =>
    tx.query<{ domain: string; keyword: string }>(`select domain, keyword from tracked_keywords where id = $1`, [keywordId]),
  );
  if (!keyword) return; // removed while the check ran

  let results;
  try {
    results = await seoData.serp(keyword.keyword, SERP_DEPTH);
  } catch {
    await db.withOrg(orgId, (tx) =>
      tx.query(`update position_checks set keywords_failed = keywords_failed + 1 where id = $1`, [checkId]),
    );
    return;
  }
  const hit = results.find((r) => sameSite(r.domain, keyword.domain));
  await db.withOrg(orgId, async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `insert into keyword_positions (org_id, check_id, keyword_id, position, url) values ($1, $2, $3, $4, $5)
       on conflict (check_id, keyword_id) do nothing returning id`,
      [orgId, checkId, keywordId, hit?.position ?? null, hit?.url || null],
    );
    // Counted once, even if the step runs twice.
    if (inserted.length) await tx.query(`update position_checks set keywords_checked = keywords_checked + 1 where id = $1`, [checkId]);
  });
}

/** Closes the check. It fails only when not one keyword could be looked up. */
export async function finishCheck({ db, orgId, checkId }: Ctx): Promise<{ checked: number; failed: number }> {
  return db.withOrg(orgId, async (tx) => {
    const [c] = await tx.query<{ keywords_total: number; keywords_checked: number; keywords_failed: number }>(
      `select keywords_total, keywords_checked, keywords_failed from position_checks where id = $1`,
      [checkId],
    );
    if (c.keywords_total > 0 && c.keywords_checked === 0) throw new Error("None of the keywords could be looked up. Try again later.");
    await tx.query(`update position_checks set status = 'completed', completed_at = now() where id = $1`, [checkId]);
    return { checked: c.keywords_checked, failed: c.keywords_failed };
  });
}

export async function markCheckFailed({ db, orgId, checkId }: Pick<Ctx, "db" | "orgId" | "checkId">, error: string) {
  await db.withOrg(orgId, (tx) =>
    tx.query(`update position_checks set status = 'failed', error = $2, completed_at = now() where id = $1`, [checkId, error]),
  );
}
