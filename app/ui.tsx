import Link from "next/link";
import type { ReactNode } from "react";

const PATHS = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  chart: "M5 20V10M12 20V4M19 20v-7",
  doc: "M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM14 3v5h5M9 13h6M9 17h6",
  search: "M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16zM21 21l-4.3-4.3",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  alert: "M12 9v4M12 17h.01M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  check: "M20 6 9 17l-5-5",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  book: "M4 19.5V5a2 2 0 0 1 2-2h14v15H6.500a2.500 2.500 0 0 0 0 5H20M8 7h8M8 11h6",
  calendar: "M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z",
  clock: "M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM12 7v5l3 2",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z",
  send: "M12 19V5M6 11l6-6 6 6",
  chat: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z",
  minus: "M5 12h14",
  plus: "M12 5v14M5 12h14",
  globe: "M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.500 5.600 12 3z",
  arrow: "M5 12h14M13 6l6 6-6 6",
  linkedin: "M4 9h4v11H4zM6 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM11 20V9h4v2a4.500 4.500 0 0 1 6 3.500V20h-4v-5.500a1.500 1.500 0 0 0-2-1.400V20z",
  megaphone: "M3 11l18-5v12L3 14v-3zM11.600 16.800a3 3 0 1 1-5.800-1.600",
  out: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
} as const;

export function Icon({ name, size = 18 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  );
}

const WORKING = ["queued", "researching", "briefing", "drafting", "checking", "publishing", "crawling", "analysing", "searching", "scoring"];
const GOOD = ["published", "completed", "approved"];
const BAD = ["failed", "halted", "rejected"];

export function statusTone(status: string) {
  if (GOOD.includes(status)) return "good";
  if (BAD.includes(status)) return "bad";
  if (WORKING.includes(status)) return "working";
  return "wait";
}

export function StatusPill({ status }: { status: string }) {
  return <span className={`pill ${statusTone(status)}`}>{status.replaceAll("_", " ")}</span>;
}

export function PageHeader({
  crumbs,
  title,
  status,
  sub,
  children,
}: {
  crumbs: { label: string; href?: string }[];
  title: string;
  status?: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-head">
      <nav className="crumbs" aria-label="Breadcrumb">
        <Link href="/" aria-label="Home">
          <Icon name="home" size={16} />
        </Link>
        {crumbs.map((c, i) => (
          <span key={i}>
            <span className="sep">›</span>
            {c.href ? <Link href={c.href}>{c.label}</Link> : c.label}
          </span>
        ))}
      </nav>
      <div className="title-row">
        <div>
          <h1>
            {title} {status}
          </h1>
          {sub && <p className="muted sub">{sub}</p>}
        </div>
        {children && <div className="actions">{children}</div>}
      </div>
    </header>
  );
}

export function Stat({ label, hint, value, badge, tone }: { label: string; hint: string; value: ReactNode; badge?: string; tone?: "good" | "bad" | "wait" }) {
  return (
    <div className="stat">
      <div>
        <div className="stat-label">{label}</div>
        <div className="muted small">{hint}</div>
      </div>
      <div className="stat-value">
        {value}
        {badge && <span className={`badge ${tone ?? "good"}`}>{badge}</span>}
      </div>
    </div>
  );
}

export function ago(date: Date | string) {
  const s = Math.max(0, (Date.now() - new Date(date).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Shown when someone is about to start an article that is already being written. */
export function DuplicateArticleWarning({ runId }: { runId: string }) {
  return (
    <p className="card warn">
      An article on this topic is already in progress. <Link href={`/runs/${runId}`}>Open it</Link>, or press “Start
      anyway” to write a second one.
      <input type="hidden" name="confirm" value="yes" />
    </p>
  );
}
