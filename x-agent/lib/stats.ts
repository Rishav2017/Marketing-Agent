import { q } from './db';
import { links } from './rules';
import { freshToken, metrics, ownPosts, type XPost } from './x';

const n = (v: unknown) => (typeof v === 'number' ? v : null);
async function save(postId: string, kind: string, p?: XPost) {
  const m = p?.public_metrics ?? {}, o = p?.non_public_metrics ?? {};
  await q(`insert into post_stats (post_id, kind, impressions, likes, replies, reposts, quotes, bookmarks, link_clicks, profile_clicks) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    on conflict (post_id, kind) do nothing`,
    [postId, kind, n(m.impression_count), n(m.like_count), n(m.reply_count), n(m.retweet_count), n(m.quote_count), n(m.bookmark_count), n(o.url_link_clicks), n(o.user_profile_clicks)]);
}

/** Bring in posts the user made on X itself, so limits, duplicates and learning count them too. */
export async function syncOwnPosts(userId: string) {
  const { token, xUserId } = await freshToken(userId);
  const [last] = await q(`select x_post_id from posts where user_id=$1 and x_post_id is not null and source in ('x','ai') order by length(x_post_id) desc, x_post_id desc limit 1`, [userId]);
  const [any] = await q(`select 1 from posts where user_id=$1 and source='x' limit 1`, [userId]);
  for (const p of await ownPosts(token, xUserId, any ? last?.x_post_id : undefined)) {
    let text = p.text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    // X adds a t.co link for attached pictures and videos. That is not a link post.
    for (const u of p.entities?.urls ?? []) if (/\/(photo|video)\/\d+$/.test(u.expanded_url ?? '')) text = text.replace(u.url, '').trim();
    const [row] = await q(`insert into posts (user_id, source, status, text, has_link, posted_at, x_post_id) values ($1,'x','posted',$2,$3,$4::timestamptz,$5) on conflict (user_id, x_post_id) do nothing returning id`,
      [userId, text, links(text).length > 0, p.created_at ?? new Date(), p.id]);
    if (row) await save(row.id, 'import', p);
  }
}

/** Read numbers 24 hours and 7 days after each post. A post that X no longer returns gets an empty row, so it is asked for once. */
export async function readDueStats() {
  const due = await q<{ id: string; user_id: string; x_post_id: string; kind: string }>(`
    select p.id, p.user_id, p.x_post_id, case when p.posted_at <= now() - interval '7 days' then '7d' else '24h' end as kind
    from posts p join x_accounts a on a.user_id=p.user_id and a.status='connected'
    where p.status='posted' and p.x_post_id is not null and p.source in ('ai','x') and p.posted_at > now() - interval '29 days' and (
      (p.posted_at <= now() - interval '7 days' and not exists (select 1 from post_stats s where s.post_id=p.id and (s.kind='7d' or (s.kind='import' and s.read_at >= p.posted_at + interval '7 days'))))
      or (p.posted_at <= now() - interval '24 hours' and p.posted_at > now() - interval '7 days' and not exists (select 1 from post_stats s where s.post_id=p.id and (s.kind='24h' or (s.kind='import' and s.read_at >= p.posted_at + interval '24 hours'))))
    ) limit 1000`);
  const byUser = Map.groupBy(due, d => d.user_id);
  for (const [userId, list] of byUser) {
    try {
      const { token } = await freshToken(userId);
      for (let i = 0; i < list.length; i += 100) {
        const part = list.slice(i, i + 100), got = new Map((await metrics(token, part.map(p => p.x_post_id))).map(m => [m.id, m]));
        for (const p of part) await save(p.id, p.kind, got.get(p.x_post_id));
      }
    } catch (e) { console.error('[stats]', (e as Error).message); }
  }
  return due.length;
}

export type Result = {
  id: string; text: string; type: string; source: string; posted_at: Date | null; x_post_id: string | null; kind: string | null;
  impressions: number | null; likes: number | null; replies: number | null; reposts: number | null; quotes: number | null; bookmarks: number | null; link_clicks: number | null; profile_clicks: number | null;
  ratio: number | null;
};
/** Posts with their best available numbers, each compared with the user's own average. */
export async function results(userId: string, days = 90): Promise<Result[]> {
  const rows = await q<Result>(`select p.id, p.text, p.type, p.source, p.posted_at, p.x_post_id, s.kind, s.impressions, s.likes, s.replies, s.reposts, s.quotes, s.bookmarks, s.link_clicks, s.profile_clicks
    from posts p left join lateral (select * from post_stats s where s.post_id=p.id and coalesce(s.impressions, s.likes, s.replies, s.reposts) is not null
      order by array_position(array['manual','7d','import','24h'], s.kind) limit 1) s on true
    where p.user_id=$1 and p.status='posted' and coalesce(p.posted_at, p.created_at) > now() - make_interval(days => $2::int) order by p.posted_at desc nulls last, p.created_at desc limit 200`, [userId, days]);
  const seen = rows.filter(r => r.impressions != null), avg = seen.reduce((t, r) => t + r.impressions!, 0) / (seen.length || 1);
  return rows.map(r => ({ ...r, ratio: r.impressions != null && seen.length > 1 && avg > 0 ? r.impressions / avg : null }));
}
