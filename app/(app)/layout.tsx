import { signOut } from "@/app/actions";
import { Icon } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { isAdminEmail } from "@/src/research/admin";
import { NavLink } from "./nav-link";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">markie</div>
        <nav className="nav">
          <NavLink href="/">
            <Icon name="chart" /> Dashboard
          </NavLink>
          <NavLink href="/brain">
            <Icon name="check" /> Brain
          </NavLink>
          <div className="nav-group">SEO agent</div>
          <NavLink href="/articles" match={["/runs"]} sub>
            <Icon name="doc" /> Articles
          </NavLink>
          <NavLink href="/audits" sub>
            <Icon name="search" /> Site audits
          </NavLink>
          <div className="nav-group">Reddit agent</div>
          <NavLink href="/reddit" sub>
            <Icon name="search" /> Threads
          </NavLink>
          <div className="nav-group">Settings</div>
          <NavLink href="/google" sub>
            <Icon name="link" /> Google connection
          </NavLink>
          {isAdminEmail(session.email) && (
            <NavLink href="/admin/research-tool" sub>
              <Icon name="link" /> Research tool
            </NavLink>
          )}
        </nav>
        <form action={signOut} className="user">
          <span className="avatar">{session.email.slice(0, 1).toUpperCase()}</span>
          <span className="user-email" title={session.email}>
            {session.email}
          </span>
          <button className="icon-btn" title="Sign out" aria-label="Sign out">
            <Icon name="out" />
          </button>
        </form>
      </aside>
      <main className="content">{children}</main>
    </div>
  );
}
