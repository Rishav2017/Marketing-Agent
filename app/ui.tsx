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
  arrow: "M5 12h14M13 6l6 6-6 6",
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
        <Link href="/" aria-label="Dashboard">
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
