import Link from "next/link";
import { PageHeader } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { getConnection } from "@/src/google/connection";
import { googleSettings } from "@/src/google/settings";
import { loadProfile } from "@/src/reddit/profile";
import { isAdminEmail } from "@/src/research/admin";
import { BrandCard } from "./brand-card";
import { StrategyCard } from "./strategy-card";

export const metadata = { title: "Context" };
export const dynamic = "force-dynamic";

export default async function ContextPage({ searchParams }: { searchParams: Promise<{ error?: string; done?: string }> }) {
  const { orgId, email } = await requireSession();
  const { error, done } = await searchParams;
  const deps = getDeps();
  const { profile, sites } = await deps.db.withOrg(orgId, async (tx) => ({
    profile: await loadProfile(tx),
    sites: await tx.query<{ domain: string }>(`select domain from sites order by domain limit 20`),
  }));
  const settings = googleSettings();
  const google = settings ? await getConnection(deps.db, orgId) : null;

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Context" }]}
        title="Context"
        sub="What the agents know about your business. They work only from what is here and what they find themselves."
      />
      <div className="tiles">
        <section className="card tile">
          <h2>Product</h2>
          {profile ? (
            <>
              <p>
                <strong>{profile.productName}</strong>
              </p>
              <p className="muted small clamp">{profile.description}</p>
              <p className="muted small">
                {profile.keywords.length} keywords · {profile.competitors.length} competitors · {profile.subreddits.length} subreddits
              </p>
            </>
          ) : (
            <p className="muted">Not set yet. The Reddit agent needs it to know what to look for.</p>
          )}
          <Link className="button secondary" href="/reddit">
            {profile ? "Edit" : "Set up"}
          </Link>
        </section>

        <section className="card tile">
          <h2>Websites</h2>
          {sites.length === 0 ? (
            <p className="muted">No site audited yet.</p>
          ) : (
            <ul className="plain">
              {sites.map((s) => (
                <li key={s.domain}>{s.domain}</li>
              ))}
            </ul>
          )}
          <Link className="button secondary" href="/audits">
            {sites.length === 0 ? "Audit a site" : "Site audits"}
          </Link>
        </section>

        <section className="card tile">
          <h2>Google</h2>
          <p className="muted">
            {!settings
              ? "Not available on this server yet."
              : google
                ? `Connected as ${google.email}. Search Console and Analytics data can be read.`
                : "Not connected. Connect it to see real traffic and rankings."}
          </p>
          {settings && (
            <Link className="button secondary" href="/google">
              {google ? "Manage" : "Connect"}
            </Link>
          )}
        </section>

        {isAdminEmail(email) && (
          <section className="card tile">
            <h2>Research tool</h2>
            <p className="muted">The shared source for new Reddit threads. Only Markie admins see this.</p>
            <Link className="button secondary" href="/admin/research-tool">
              Manage
            </Link>
          </section>
        )}
      </div>
      <StrategyCard orgId={orgId} error={error} done={done} />
      <BrandCard orgId={orgId} error={error} done={done} />
    </>
  );
}
