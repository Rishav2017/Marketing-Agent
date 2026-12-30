import { ChevronDown, Crown, Gauge, Link2, Puzzle, Swords, TrendingUp } from "lucide-react";
import { cookies } from "next/headers";
import { THEME_COOKIE, readTheme } from "@/app/theme";
import { Icon } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { loadChat } from "@/src/brain/chat";
import { capabilities } from "@/src/capabilities";
import { getDeps } from "@/src/deps";
import { ChatPanel } from "./chat-panel";
import { NavLink } from "./nav-link";
import { SettingsMenu } from "./settings-menu";

/** Where each agent's channel opens. An agent without an entry is listed by its title, unlinked. */
const CHANNELS: Record<string, { label: string; href: string; match?: string[]; icon: "globe" | "doc" | "chat" }> = {
  "seo-article": { label: "Articles", href: "/articles", match: ["/runs"], icon: "doc" },
  "reddit-threads": { label: "Reddit", href: "/reddit", icon: "chat" },
};
const ORDER = Object.keys(CHANNELS);
/** Agents that live in the SEO group below, not in the channel list. */
const IN_SEO_GROUP = ["seo-audit", "seo-domain", "seo-positions"];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  const theme = readTheme((await cookies()).get(THEME_COOKIE)?.value);
  const { todo, messages } = await getDeps().db.withOrg(session.orgId, async (tx) => {
    const [{ n }] = await tx.query<{ n: number }>(
      `select (select count(*) from brain_proposals where status = 'proposed')::int
            + (select count(*) from runs where status = 'awaiting_approval')::int as n`,
    );
    return { todo: n, messages: await loadChat(tx) };
  });
  const channels = capabilities.filter((c) => !IN_SEO_GROUP.includes(c.id)).sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99));

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">markie</div>
        <div className="seg">
          <NavLink href="/">
            <Icon name="home" size={16} /> Home
          </NavLink>
          <NavLink href="/analytics">
            <Icon name="chart" size={16} /> Analytics
          </NavLink>
        </div>
        <nav className="nav">
          <NavLink href="/brain">
            <Icon name="list" /> To Do
            {todo > 0 && <span className="badge">{todo}</span>}
          </NavLink>
          <NavLink href="/context" match={["/google", "/admin"]}>
            <Icon name="folder" /> Context
          </NavLink>
          <NavLink href="/library">
            <Icon name="book" /> Library
          </NavLink>
          <span className="nav-item locked" title="Coming soon">
            <Icon name="calendar" /> Calendar <Icon name="lock" size={14} />
          </span>
          <span className="nav-item locked" title="Coming soon">
            <Icon name="clock" /> Automations <Icon name="lock" size={14} />
          </span>

          <div className="nav-group">Channels</div>
          {channels.map((c) => {
            const channel = CHANNELS[c.id];
            return channel ? (
              <NavLink key={c.id} href={channel.href} match={channel.match}>
                <Icon name={channel.icon} /> {channel.label}
              </NavLink>
            ) : (
              <span key={c.id} className="nav-item">
                <Icon name="doc" /> {c.title}
              </span>
            );
          })}

          <div className="nav-group">SEO</div>
          <NavLink href="/seo/actions">
            <TrendingUp size={18} aria-hidden /> Growth Actions
          </NavLink>
          <details className="nav-fold tight" open>
            <summary className="nav-item">
              <Gauge size={18} aria-hidden /> Site Performance <ChevronDown size={16} aria-hidden className="chev" />
            </summary>
            <NavLink href="/audits" sub>
              Site Audit
            </NavLink>
            <NavLink href="/seo/positions" sub>
              Position Tracking
            </NavLink>
          </details>
          <details className="nav-fold tight" open>
            <summary className="nav-item">
              <Swords size={18} aria-hidden /> Competitive Analysis <ChevronDown size={16} aria-hidden className="chev" />
            </summary>
            <NavLink href="/seo/domain" sub>
              Domain Overview
            </NavLink>
            <NavLink href="/seo/rankings" sub>
              Organic Rankings
            </NavLink>
            <NavLink href="/seo/top-pages" sub>
              Top Pages
            </NavLink>
          </details>
          <details className="nav-fold tight">
            <summary className="nav-item">
              <Link2 size={18} aria-hidden /> Off Page <ChevronDown size={16} aria-hidden className="chev" />
            </summary>
            <NavLink href="/seo/backlinks" sub>
              Backlinks
            </NavLink>
            <NavLink href="/seo/backlink-audit" sub>
              Backlink Audit
            </NavLink>
          </details>

          <details className="nav-fold" open>
            <summary className="nav-item">
              <Puzzle size={18} aria-hidden /> Add-ons <ChevronDown size={16} aria-hidden className="chev" />
            </summary>
            <NavLink href="/add-ons/directory-submission" sub>
              <Link2 size={16} aria-hidden /> Get 350+ Backlinks
            </NavLink>
            <NavLink href="/add-ons/human-curated" sub>
              <Crown size={16} aria-hidden /> Human Curated Service
            </NavLink>
          </details>
        </nav>
        <SettingsMenu email={session.email} initialTheme={theme} />
      </aside>
      <main className="content">{children}</main>
      <ChatPanel initial={messages.map((m) => ({ id: m.id, role: m.role, content: m.content, proposalId: m.proposalId }))} />
    </div>
  );
}
