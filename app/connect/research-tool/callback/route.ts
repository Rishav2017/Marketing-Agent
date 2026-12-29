import { timingSafeEqual } from "node:crypto";
import { redirect } from "next/navigation";
import { getDeps } from "@/src/deps";
import { env } from "@/src/env";
import { requireAdmin } from "@/src/research/admin";
import { loadConnection, recordFailure, saveAccess, savePending } from "@/src/research/connection";
import { ResearchToolError } from "@/src/research/http";
import { finish } from "@/src/research/signin";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const PAGE = "/admin/research-tool";

/** The research tool sends the admin back here with a one-time code. */
export async function GET(request: Request) {
  const admin = await requireAdmin();
  const key = env().MARKIE_ENCRYPTION_KEY;
  if (!key) redirect(`${PAGE}?error=not-configured`);
  const { db } = getDeps();

  const url = new URL(request.url);
  const connection = await loadConnection(db, key);
  const pending = connection?.pending;
  // One use only, whatever happens next.
  if (pending) await savePending(db, key, null);

  if (url.searchParams.get("error")) redirect(`${PAGE}?error=denied`);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (!pending || pending.expiresAt < Date.now() || !state || !same(state, pending.state) || !code) {
    redirect(`${PAGE}?error=state`);
  }

  let outcome = "connected=1";
  try {
    await saveAccess(db, key, await finish(pending, code), admin.email);
  } catch (err) {
    if (!(err instanceof ResearchToolError)) throw err;
    await recordFailure(db, err.message, false);
    outcome = "error=exchange";
  }
  redirect(`${PAGE}?${outcome}`);
}
