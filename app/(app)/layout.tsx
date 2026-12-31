import { ChevronDown, Crown, Link2, Puzzle } from "lucide-react";
import Image from "next/image";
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
/** Agents reached from another agent's page, so they get no sidebar entry of their own. */
const UNDER_ANOTHER = new Set(["meta-ads-plan"]);
const CHANNELS: Record<string, { label: string; href: string; match?: string[]; icon: "globe" | "doc" | "chat" | "linkedin" | "megaphone" }> = {
  "seo-article": { label: "Articles", href: "/articles", match: ["/runs"], icon: "doc" },
  "reddit-threads": { label: "Reddit", href: "/reddit", icon: "chat" },
  "linkedin-posts": { label: "LinkedIn", href: "/linkedin", icon: "linkedin" },
  "facebook-posts": { label: "Facebook", href: "/facebook", icon: "chat" },
  "x-posts": { label: "X", href: "/x", icon: "chat" },
  "ads-plan": { label: "Ads", href: "/ads", icon: "megaphone" },
};
/** Channels shown with their own logo instead of a line icon. */
const LOGOS: Record<string, string> = { "reddit-threads": "/reddit.svg", "linkedin-posts": "/linkedin.svg", "facebook-posts": "/facebook.svg", "x-posts": "/x.svg", "ads-plan": "/ads.svg" };
const ORDER = Object.keys(CHANNELS);
/** Agents that live behind the single SEO link, not in the channel list. */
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
          <NavLink href="/calendar">
            <Icon name="calendar" /> Calendar
          </NavLink>
          <span className="nav-item locked" title="Coming soon">
            <Icon name="clock" /> Automations <Icon name="lock" size={14} />
          </span>

          <div className="nav-group">Channels</div>
          <NavLink href="/seo" match={["/audits"]}>
            <Icon name="globe" /> SEO
          </NavLink>
          {channels.filter((c) => !UNDER_ANOTHER.has(c.id)).map((c) => {
            const channel = CHANNELS[c.id];
            return channel ? (
              <NavLink key={c.id} href={channel.href} match={channel.match}>
                {LOGOS[c.id] ? <Image src={LOGOS[c.id]} alt="" width={18} height={18} unoptimized /> : <Icon name={channel.icon} />} {channel.label}
              </NavLink>
            ) : (
              <span key={c.id} className="nav-item">
                <Icon name="doc" /> {c.title}
              </span>
            );
          })}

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
