import type { Tx } from "../db/client";
import { STALE_RUNNING_MINUTES } from "./posts";

export const CALENDAR_KINDS = ["scheduled", "posted", "missed", "article", "ads", "reddit", "audit"] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

export type CalendarItem = {
  id: string;
  kind: CalendarKind;
  /** What it is, in a few words. */
  title: string;
  at: Date;
  /** Where a person opens it. Always a path inside this app. */
  href: string;
};

export const KIND_LABELS: Record<CalendarKind, string> = {
  scheduled: "Scheduled post",
  posted: "Posted",
  missed: "Not posted",
  article: "Article",
  ads: "Ad plan",
  reddit: "Reddit scan",
  audit: "Site audit",
};

const NETWORKS = [
  { id: "linkedin", name: "LinkedIn", posts: "linkedin_posts", path: "/linkedin" },
  { id: "facebook", name: "Facebook", posts: "facebook_posts", path: "/facebook" },
  { id: "x", name: "X", posts: "x_posts", path: "/x" },
] as const;

const short = (text: string, n = 60) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

/**
 * Everything that is planned or happened between two instants, for the calendar:
 * posts waiting for their time, posts that went out or were missed, and the work the agents did.
 * Read-only. Table names are constants from this file.
 */
export async function loadCalendar(tx: Tx, from: Date, to: Date): Promise<CalendarItem[]> {
  const items: CalendarItem[] = [];
  for (const n of NETWORKS) {
    const waiting = await tx.query<{ id: string; run_at: Date; status: string; angle: string | null }>(
      `select s.id, s.run_at,
              case when s.status = 'running' and s.updated_at < now() - make_interval(mins => $4::int) then 'unclear' else s.status end as status,
              p.angle
         from scheduled_posts s left join ${n.posts} p on p.id = s.post_id
        where s.channel = $1 and s.run_at >= $2 and s.run_at < $3 and s.status in ('scheduled', 'running', 'missed', 'unclear')`,
      [n.id, from, to, STALE_RUNNING_MINUTES],
    );
    for (const w of waiting) {
      const pending = w.status === "scheduled" || w.status === "running";
      items.push({
        id: `s-${w.id}`,
        kind: pending ? "scheduled" : "missed",
        title: `${n.name}${w.status === "missed" ? ", not posted" : w.status === "unclear" ? ", outcome not known" : ""}: ${short(w.angle ?? "a post")}`,
        at: w.run_at,
        href: `${n.path}?show=approved`,
      });
    }
    const posted = await tx.query<{ id: string; decided_at: Date; angle: string; posted_via: string | null }>(
      `select id, decided_at, angle, posted_via from ${n.posts} where status = 'posted' and decided_at >= $1 and decided_at < $2`,
      [from, to],
    );
    for (const p of posted) {
      items.push({ id: `p-${p.id}`, kind: "posted", title: `${n.name}${p.posted_via === "practice" ? " (practice)" : ""}: ${short(p.angle)}`, at: p.decided_at, href: `${n.path}?show=posted` });
    }
  }

  const runs = await tx.query<{ id: string; topic: string; status: string; created_at: Date }>(
    `select id, topic, status, created_at from runs where created_at >= $1 and created_at < $2`,
    [from, to],
  );
  for (const r of runs) items.push({ id: `r-${r.id}`, kind: "article", title: `${r.status === "published" ? "Published" : "Article"}: ${short(r.topic)}`, at: r.created_at, href: `/runs/${r.id}` });

  const plans = await tx.query<{ id: string; network: string; page_url: string; created_at: Date; sent_at: Date | null }>(
    `select id, network, page_url, created_at, sent_at from ad_plans where created_at >= $1 and created_at < $2`,
    [from, to],
  );
  for (const p of plans) {
    items.push({
      id: `a-${p.id}`,
      kind: "ads",
      title: `${p.network === "meta" ? "Facebook ad" : "Google Search ad"} plan${p.sent_at ? ", created paused" : ""}: ${short(p.page_url.replace(/^https?:\/\//, ""), 40)}`,
      at: p.created_at,
      href: `${p.network === "meta" ? "/ads/meta" : "/ads"}?plan=${p.id}`,
    });
  }

  const scans = await tx.query<{ id: string; threads_found: number; created_at: Date }>(
    `select id, threads_found, created_at from reddit_scans where created_at >= $1 and created_at < $2`,
    [from, to],
  );
  for (const s of scans) items.push({ id: `d-${s.id}`, kind: "reddit", title: `Reddit scan: ${s.threads_found} ${s.threads_found === 1 ? "thread" : "threads"} found`, at: s.created_at, href: "/reddit" });

  const audits = await tx.query<{ id: string; health_score: number | null; created_at: Date }>(
    `select id, health_score, created_at from audits where created_at >= $1 and created_at < $2`,
    [from, to],
  );
  for (const a of audits) items.push({ id: `u-${a.id}`, kind: "audit", title: `Site audit${a.health_score === null ? "" : `: health ${a.health_score}`}`, at: a.created_at, href: `/audits/${a.id}` });

  return items.sort((a, b) => a.at.getTime() - b.at.getTime());
}
