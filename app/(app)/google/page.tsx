import Link from "next/link";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { listGaProperties, runGaReport, type GaProperty } from "@/src/google/analytics";
import { getAccessToken, getConnection } from "@/src/google/connection";
import { listGscSites, matchGscSite, queryGsc, type GscSite } from "@/src/google/search-console";
import { googleSettings } from "@/src/google/settings";
import { disconnectGoogle, linkSiteProperties } from "@/app/actions";
import { PageHeader } from "@/app/ui";

export const metadata = { title: "Google" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  "not-configured": "Google is not set up on this server yet (see below).",
  denied: "Access was not granted on Google's screen.",
  state: "The sign-in could not be verified. Please try connecting again.",
  scopes: "Both Search Console and Analytics access need to be ticked on Google's screen. Please connect again.",
  exchange: "Google rejected the sign-in. Please try connecting again.",
  "invalid-property": "That Analytics property is not valid.",
};

const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
const n = (v: number) => Math.round(v).toLocaleString("en-US");

type SiteRow = { id: string; domain: string; gsc_site_url: string | null; ga_property_id: string | null };

export default async function GooglePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; connected?: string }>;
}) {
  const { orgId } = await requireSession();
  const { error, connected } = await searchParams;
  const { db } = getDeps();
  const settings = googleSettings();
  const connection = settings ? await getConnection(db, orgId) : null;

  let gscSites: GscSite[] = [];
  let gaProperties: GaProperty[] = [];
  let apiError = "";
  let token: string | null = null;
  if (settings && connection) {
    try {
      token = await getAccessToken(db, settings, orgId);
      if (token) [gscSites, gaProperties] = await Promise.all([listGscSites(token), listGaProperties(token)]);
    } catch (err) {
      apiError = (err as Error).message;
    }
  }

  const sites = await db.withOrg(orgId, (tx) =>
    tx.query<SiteRow>(`select id, domain, gsc_site_url, ga_property_id from sites order by domain`),
  );

  // Last 28 full days for each linked site. Search Console data lags about 2 days.
  const summaries = await Promise.all(
    sites.map(async (s) => {
      const out: { clicks?: number; impressions?: number; sessions?: number; error?: string } = {};
      if (!token) return out;
      try {
        if (s.gsc_site_url) {
          const [row] = await queryGsc(token, s.gsc_site_url, { startDate: day(30), endDate: day(3), dimensions: [] });
          out.clicks = row?.clicks ?? 0;
          out.impressions = row?.impressions ?? 0;
        }
        if (s.ga_property_id) {
          const [row] = await runGaReport(token, s.ga_property_id, {
            startDate: "28daysAgo",
            endDate: "yesterday",
            dimensions: [],
            metrics: ["sessions"],
            organicOnly: true,
          });
          out.sessions = row?.metrics[0] ?? 0;
        }
      } catch (err) {
        out.error = (err as Error).message;
      }
      return out;
    }),
  );

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Context", href: "/context" }, { label: "Google connection" }]}
        title="Google connection"
        status={connection ? <span className="pill good">Connected</span> : <span className="pill wait">Not connected</span>}
        sub="Read-only access to Search Console and Analytics."
      />
      {error && <p className="error">{ERRORS[error] ?? "Something went wrong."}</p>}
      {connected && <p className="ok">Google connected.</p>}

      {!settings && (
        <section className="card">
          <h2>Not set up yet</h2>
          <p>
            Add <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code> and <code>MARKIE_ENCRYPTION_KEY</code> to
            the environment and restart the server. The README explains how to create the Google OAuth client.
          </p>
        </section>
      )}

      {settings && !connection && (
        <section className="card">
          <p>
            Connect a Google account to read your Search Console and Analytics data. Access is read-only and can be
            removed at any time.
          </p>
          <p>
            <a className="button" href="/connect/google">
              Connect Google
            </a>
          </p>
        </section>
      )}

      {settings && connection && (
        <>
          <section className="card row">
            <p>
              Connected as <strong>{connection.email}</strong>{" "}
              <span className="muted">since {new Date(connection.connectedAt).toLocaleDateString()}</span>
            </p>
            <form action={disconnectGoogle}>
              <button className="secondary">Disconnect</button>
            </form>
          </section>
          {apiError && <p className="error">Could not read from Google: {apiError}</p>}

          <section className="card">
            <h2>Your sites</h2>
            {sites.length === 0 ? (
              <p className="muted">
                No sites yet. <Link href="/audits">Run an audit</Link> to add one, then link its Google properties here.
              </p>
            ) : (
              sites.map((s, i) => {
                const suggested = matchGscSite(gscSites, s.domain)?.siteUrl ?? "";
                const sum = summaries[i];
                return (
                  <form action={linkSiteProperties.bind(null, s.id)} className="site-link stack" key={s.id}>
                    <h3>{s.domain}</h3>
                    <label>
                      Search Console property
                      <select name="gsc" defaultValue={s.gsc_site_url ?? suggested}>
                        <option value="">Not linked</option>
                        {gscSites.map((g) => (
                          <option key={g.siteUrl} value={g.siteUrl}>
                            {g.siteUrl}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Analytics property
                      <select name="ga" defaultValue={s.ga_property_id ?? ""}>
                        <option value="">Not linked</option>
                        {gaProperties.map((p) => (
                          <option key={p.propertyId} value={p.propertyId}>
                            {p.displayName} ({p.account})
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="submit">Save</button>
                    {sum.error && <p className="error">{sum.error}</p>}
                    {(sum.clicks !== undefined || sum.sessions !== undefined) && (
                      <p className="muted">
                        Last 28 days:
                        {sum.clicks !== undefined && ` ${n(sum.clicks)} clicks, ${n(sum.impressions ?? 0)} impressions in Google Search.`}
                        {sum.sessions !== undefined && ` ${n(sum.sessions)} organic sessions in Analytics.`}
                      </p>
                    )}
                  </form>
                );
              })
            )}
          </section>

          <section className="card">
            <h2>What this account can read</h2>
            <p className="muted">
              {gscSites.length} Search Console {gscSites.length === 1 ? "property" : "properties"} ·{" "}
              {gaProperties.length} Analytics {gaProperties.length === 1 ? "property" : "properties"}
            </p>
          </section>
        </>
      )}
    </>
  );
}
