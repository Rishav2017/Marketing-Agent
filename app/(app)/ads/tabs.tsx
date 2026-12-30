import Link from "next/link";

/** The two kinds of ad plan live under one "Ads" entry in the sidebar. */
export function AdsTabs({ active }: { active: "search" | "meta" }) {
  return (
    <nav className="tabs ads-tabs" aria-label="Kind of ad">
      <Link className={`tab${active === "search" ? " active" : ""}`} href="/ads" aria-current={active === "search" ? "page" : undefined}>
        Google Search
      </Link>
      <Link className={`tab${active === "meta" ? " active" : ""}`} href="/ads/meta" aria-current={active === "meta" ? "page" : undefined}>
        Facebook and Instagram
      </Link>
    </nav>
  );
}

/** Where a plan is on its way to the ad account. Shows progress only; the buttons that move it are below. */
export function AdSteps({ approved, checked, sendStatus, platform }: { approved: boolean; checked: boolean; sendStatus: string | null; platform: string }) {
  const sent = sendStatus === "sent";
  const steps = [
    { label: "Written", todo: "Write", done: true },
    { label: "Approved", todo: "Approve", done: approved },
    { label: `Checked with ${platform}`, todo: `Check with ${platform}`, done: approved && (checked || Boolean(sendStatus)) },
    { label: "Created, paused", todo: "Create, paused", done: sent },
  ];
  const current = steps.findIndex((s) => !s.done);
  return (
    <ol className="ads-progress" aria-label="Progress of this plan">
      {steps.map((s, i) => (
        <li key={s.label} className={s.done ? "done" : i === current ? "current" : undefined} aria-current={i === current ? "step" : undefined}>
          <span className="ads-progress-dot" aria-hidden="true">
            {s.done ? "✓" : i + 1}
          </span>
          {s.done ? s.label : s.todo}
        </li>
      ))}
    </ol>
  );
}

/** A small label for where a plan stands. */
export function PlanStatus({ review, sendStatus }: { review: string; sendStatus: string | null }) {
  if (sendStatus === "sent") return <span className="chip high">Created, paused</span>;
  if (sendStatus) return <span className="chip medium">Being created</span>;
  return review === "approved" ? <span className="chip sub">Approved</span> : <span className="chip">Draft</span>;
}
