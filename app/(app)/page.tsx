import Link from "next/link";
import { dismissBrainProposal } from "@/app/actions";
import { Icon, PageHeader } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { listProposals, runBrain } from "@/src/brain/proposals";
import { capabilities } from "@/src/capabilities";
import { getDeps } from "@/src/deps";
import { getConnection } from "@/src/google/connection";
import { googleSettings } from "@/src/google/settings";
import { loadProfile } from "@/src/reddit/profile";

export const metadata = { title: "Home" };
export const dynamic = "force-dynamic";

type Item = {
  key: string;
  icon: "doc" | "list" | "link" | "search" | "chat";
  lead?: string;
  title: string;
  detail?: string;
  href: string;
  action: string;
  /** A suggestion can be skipped from here. */
  proposalId?: string;
};

/** "rishav.kumar@x.com" -> "Rishav". */
const nameOf = (email: string) => {
  const first = email.split("@")[0].split(/[._+-]/)[0];
  return first ? first[0].toUpperCase() + first.slice(1) : "there";
};
const MAX_SUGGESTIONS = 6;

export default async function Home() {
  const { orgId, email } = await requireSession();
  const deps = getDeps();
  const freshScans = await deps.threadResearch.available();
  const d = await deps.db.withOrg(orgId, async (tx) => {
    // One pass of the brain, so the list is about what exists now.
    await runBrain(tx, orgId, capabilities, { now: new Date(), freshScans });
    return {
      open: (await listProposals(tx)).filter((p) => p.status === "proposed"),
      approvals: await tx.query<{ id: string; topic: string }>(
        `select id, topic from runs where status = 'awaiting_approval' order by updated_at desc limit 5`,
      ),
      profile: await loadProfile(tx),
      audits: (await tx.query<{ n: number }>(`select count(*)::int as n from audits`))[0].n,
    };
  });
  const google = googleSettings() ? await getConnection(deps.db, orgId) : undefined;

  const items: Item[] = [
    ...d.approvals.map((r) => ({
      key: `run-${r.id}`,
      icon: "doc" as const,
      lead: "Ready to review",
      title: r.topic,
      href: `/runs/${r.id}`,
      action: "Review",
    })),
    ...d.open.slice(0, MAX_SUGGESTIONS).map((p) => ({
      key: p.id,
      icon: "list" as const,
      title: p.title,
      detail:
        (typeof p.input.topic === "string" && p.input.topic) ||
        (Array.isArray(p.input.keywords) && (p.input.keywords as string[]).join(", ")) ||
        (typeof p.input.domain === "string" && p.input.domain) ||
        p.evidence[0]?.subject,
      href: `/brain#s-${p.id}`,
      action: "Review",
      proposalId: p.id,
    })),
    ...(google === null
      ? [{ key: "google", icon: "link" as const, title: "Connect Google to see your real traffic and rankings", href: "/google", action: "Connect" }]
      : []),
    ...(d.audits === 0
      ? [{ key: "audit", icon: "search" as const, title: "Run your first site audit", href: "/audits", action: "Start" }]
      : []),
    ...(!d.profile
      ? [{ key: "profile", icon: "chat" as const, title: "Tell the Reddit agent what to look for", href: "/reddit", action: "Set up" }]
      : []),
  ];
  const more = d.open.length - Math.min(d.open.length, MAX_SUGGESTIONS);

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Home" }]}
        title={`Welcome, ${nameOf(email)}.`}
        sub={
          items.length === 0
            ? "Nothing needs you right now."
            : `${items.length + more} ${items.length + more === 1 ? "item needs" : "items need"} your attention. Approve, edit, or skip.`
        }
      />

      <section className="col">
        <div className="row">
          <h2>Today</h2>
          {d.open.length > 0 && (
            <Link className="small" href="/brain">
              Open To Do →
            </Link>
          )}
        </div>
        {items.length === 0 ? (
          <p className="card empty">
            You are all caught up. Ask the brain on the right what to do next, or start something from a channel.
          </p>
        ) : (
          <ul className="today">
            {items.map((item) => (
              <li key={item.key} className="today-item">
                <span className="today-icon">
                  <Icon name={item.icon} />
                </span>
                <span className="today-text">
                  <span className="today-title">
                    {item.lead && <span className="muted">{item.lead} · </span>}
                    {item.title}
                  </span>
                  {item.detail && <span className="muted small">{item.detail}</span>}
                </span>
                {item.proposalId && (
                  <form action={dismissBrainProposal.bind(null, item.proposalId, "/")}>
                    <button type="submit" className="link-btn">
                      Not now
                    </button>
                  </form>
                )}
                <Link className="button" href={item.href}>
                  {item.action}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {more > 0 && (
          <p className="muted small">
            And {more} more in <Link href="/brain">To Do</Link>.
          </p>
        )}
      </section>
    </>
  );
}
