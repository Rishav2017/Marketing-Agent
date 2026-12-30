import { getDeps } from "@/src/deps";
import { env } from "@/src/env";
import { requireAdmin, researchRedirectUri } from "@/src/research/admin";
import { DEFAULT_ADDRESS, loadConnection } from "@/src/research/connection";
import { removeResearchTool, saveResearchTool, signInToResearchTool, testResearchTool } from "@/app/actions";
import { ago, PageHeader, StatusPill } from "@/app/ui";

export const metadata = { title: "Research tool" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  "not-configured": "Set MARKIE_ENCRYPTION_KEY on the server first: it encrypts the stored sign-in.",
  address: "Enter the tool's address, starting with https://, and choose how to sign in.",
  key: "Enter the access key.",
  "sign-in": "The sign-in could not be started. The reason is shown below.",
  denied: "The sign-in was cancelled at the tool.",
  state: "That sign-in link was not valid any more. Start the sign-in again.",
  exchange: "The tool did not accept the sign-in. The reason is shown below.",
  test: "The test search failed. The reason is shown below.",
};
const AUTH: Record<string, string> = { oauth: "Sign-in at the tool", key: "Access key", none: "No sign-in" };

export default async function ResearchToolPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; saved?: string; connected?: string; tested?: string; removed?: string }>;
}) {
  await requireAdmin();
  const q = await searchParams;
  const e = env();
  const key = e.MARKIE_ENCRYPTION_KEY;
  const connection = key ? await loadConnection(getDeps().db, key) : null;
  const source = e.MARKIE_THREAD_SOURCE;

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Context", href: "/context" }, { label: "Research tool" }]}
        title="Research tool"
        sub="One connection, used by every organisation's new-thread Reddit scans. Only Markie admins see this page."
      />

      {q.error && <p className="error">{ERRORS[q.error] ?? "Something went wrong."}</p>}
      {q.saved && <p className="ok">Saved.</p>}
      {q.connected && <p className="ok">Signed in. Run a test search to check it.</p>}
      {q.removed && <p className="ok">Removed. New-thread scans are now off for everyone.</p>}
      {q.tested !== undefined && <p className="ok">The test search worked and found {q.tested} Reddit threads.</p>}

      {source !== "mcp" && (
        <p className="card warn">
          This server is set to MARKIE_THREAD_SOURCE={source}, so the connection below is not used
          {source === "off" ? " and new-thread scans are off" : ""}. Set it to mcp to use a research tool.
        </p>
      )}

      <section className="card">
        <h2>Status</h2>
        {!connection ? (
          <p className="muted">No research tool is connected.</p>
        ) : (
          <>
            <p>
              <StatusPill status={connection.status} /> <span className="urls">{connection.address}</span>
            </p>
            <p className="muted small">
              {AUTH[connection.auth]} · last changed {ago(connection.updatedAt)}
              {connection.updatedBy ? ` by ${connection.updatedBy}` : ""}
            </p>
            {connection.lastError && <p className="error small">Last problem: {connection.lastError}</p>}
            <div className="inline-form">
              {connection.auth === "oauth" && (
                <form action={signInToResearchTool}>
                  <button type="submit">{connection.status === "connected" ? "Sign in again" : "Sign in"}</button>
                </form>
              )}
              <form action={testResearchTool}>
                <button type="submit" className="secondary">
                  Test search
                </button>
              </form>
              <form action={removeResearchTool}>
                <button type="submit" className="secondary">
                  Remove
                </button>
              </form>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <h2>{connection ? "Change the tool" : "Connect a tool"}</h2>
        <p className="muted small">
          Any server that speaks MCP and has a read-only Reddit search works: Dialog&apos;s hosted server, or one you
          host yourself. Only its search is ever called. Changing the address or the kind of sign-in forgets the
          stored sign-in.
        </p>
        <form action={saveResearchTool} className="stack">
          <label>
            Address
            <input name="address" required defaultValue={connection?.address ?? DEFAULT_ADDRESS} />
          </label>
          <label>
            How to sign in
            <select name="auth" defaultValue={connection?.auth ?? "oauth"}>
              <option value="oauth">Sign-in at the tool (Dialog&apos;s hosted server)</option>
              <option value="key">Access key (a self-hosted server with a fixed key)</option>
              <option value="none">No sign-in (a self-hosted server on a private network)</option>
            </select>
          </label>
          <label>
            Access key <span className="muted">(only for &quot;Access key&quot;; stored encrypted, never shown again)</span>
            <input name="accessKey" type="password" autoComplete="off" />
          </label>
          <div className="inline-form">
            <button type="submit">Save</button>
          </div>
        </form>
        <p className="muted small">The tool sends the admin back to: {researchRedirectUri()}</p>
      </section>
    </>
  );
}
