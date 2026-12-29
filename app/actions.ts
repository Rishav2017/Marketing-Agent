"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getRun, resumeHook } from "workflow/api";
import { HookNotFoundError } from "workflow/errors";
import { requireSession, supabaseServer } from "@/src/auth";
import { getCapability } from "@/src/capabilities";
import { getDeps } from "@/src/deps";
import { approvalToken } from "@/src/nodes/approval";
import { ApprovalDecision } from "@/src/schemas";
import { stopAudit as stopAuditRun } from "@/src/audit/run";
import { disconnect } from "@/src/google/connection";
import { googleSettings } from "@/src/google/settings";
import { loadFindingForArticle, sourceOf } from "@/src/handoffs/audit-to-article";
import { listOf, RedditProfile, saveProfile } from "@/src/reddit/profile";

const UUID = /^[0-9a-f-]{36}$/i;

export async function signIn(formData: FormData) {
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.signInWithPassword({
    email: String(formData.get("email") ?? ""),
    password: String(formData.get("password") ?? ""),
  });
  redirect(error ? "/login?error=invalid" : "/");
}

export async function signOut() {
  const supabase = await supabaseServer();
  await supabase.auth.signOut();
  redirect("/login");
}

/**
 * The one way a capability is started from the app: check the input against the
 * capability's own schema, let it create its row and start its workflow, then
 * show its status page. Bad input goes back to the form it came from.
 */
async function startCapability(orgId: string, id: string, raw: unknown, onInvalid: string): Promise<never> {
  const capability = getCapability(id);
  const parsed = capability.inputSchema.safeParse(raw);
  if (!parsed.success) redirect(onInvalid);
  const started = await capability.createAndStart(orgId, parsed.data);
  redirect(started.statusPath);
}

const competitorsOf = (formData: FormData) =>
  String(formData.get("competitors") ?? "")
    .split(/[\s,]+/)
    .filter(Boolean);

export async function startRun(formData: FormData) {
  const { orgId } = await requireSession();
  await startCapability(
    orgId,
    "seo-article",
    // No source here: a form can never claim a run came from an audit.
    { topic: formData.get("topic"), keyword: formData.get("keyword"), competitors: competitorsOf(formData) },
    "/?error=invalid-input",
  );
}

/**
 * Audit -> article handoff. The person confirms the topic and keyword; where the
 * run came from is read from the finding itself, under RLS, not from the form.
 */
export async function startArticleFromFinding(findingId: string, formData: FormData) {
  const { orgId } = await requireSession();
  const finding = UUID.test(findingId)
    ? await getDeps().db.withOrg(orgId, (tx) => loadFindingForArticle(tx, findingId))
    : null;
  if (!finding) redirect("/audits?error=finding-not-found");
  await startCapability(
    orgId,
    "seo-article",
    {
      topic: formData.get("topic"),
      keyword: formData.get("keyword"),
      competitors: competitorsOf(formData),
      source: sourceOf(finding),
    },
    `/articles/new?finding=${findingId}&error=invalid-input`,
  );
}

export async function respondToApproval(runId: string, approved: boolean, formData: FormData) {
  const { orgId, email } = await requireSession();

  // Authorisation: the lookup runs under RLS for the caller's org, so a run
  // from another org is simply not found. The hook token alone grants nothing.
  const [pending] = await getDeps().db.withOrg(orgId, (tx) =>
    tx.query(`select 1 from approvals where run_id = $1 and status = 'pending'`, [runId]),
  );
  if (pending) {
    const decision = ApprovalDecision.parse({
      approved,
      decidedBy: email,
      comment: String(formData.get("comment") ?? ""),
    });
    try {
      // Wakes the suspended workflow; it records the decision and carries on.
      await resumeHook(approvalToken(runId), decision);
    } catch (err) {
      if (!HookNotFoundError.is(err)) throw err; // already decided
    }
  }
  revalidatePath(`/runs/${runId}`);
}

export async function startAudit(formData: FormData) {
  const { orgId } = await requireSession();
  await startCapability(orgId, "seo-audit", { domain: String(formData.get("domain") ?? "") }, "/audits?error=invalid-domain");
}

/** What the organisation sells and what to search Reddit for. Typed by a signed-in member. */
export async function saveRedditProfile(formData: FormData) {
  const { orgId } = await requireSession();
  const parsed = RedditProfile.safeParse({
    productName: formData.get("productName"),
    description: formData.get("description"),
    audience: formData.get("audience") ?? "",
    keywords: listOf(formData.get("keywords")),
    competitors: listOf(formData.get("competitors")),
    subreddits: listOf(formData.get("subreddits")),
  });
  if (!parsed.success) redirect("/reddit?error=invalid-profile");
  await getDeps().db.withOrg(orgId, (tx) => saveProfile(tx, orgId, parsed.data));
  redirect("/reddit?saved=1");
}

export async function startRedditScan() {
  const { orgId } = await requireSession();
  try {
    await startCapability(orgId, "reddit-threads", {}, "/reddit?error=invalid-input");
  } catch (err) {
    // Compared by name: the capability may be a separately bundled copy of the module.
    if ((err as Error)?.name === "NoRedditProfile") redirect("/reddit?error=no-profile");
    throw err;
  }
}

export async function stopAudit(auditId: string) {
  const { orgId } = await requireSession();
  const { db, crawler } = getDeps();
  // RLS limits this to the caller's own audits.
  const stopped = await stopAuditRun({ db, crawler, orgId, auditId });
  if (stopped?.workflowRunId) {
    await getRun(stopped.workflowRunId)
      .cancel()
      .catch(() => {}); // already finished
  }
  revalidatePath(`/audits/${auditId}`);
}

export async function disconnectGoogle() {
  const { orgId } = await requireSession();
  const settings = googleSettings();
  if (settings) await disconnect(getDeps().db, settings, orgId);
  redirect("/google");
}

/** Remember which Search Console and Analytics properties belong to a site. */
export async function linkSiteProperties(siteId: string, formData: FormData) {
  const { orgId } = await requireSession();
  const gsc = String(formData.get("gsc") ?? "").slice(0, 500) || null;
  const ga = String(formData.get("ga") ?? "") || null;
  if (ga && !/^\d+$/.test(ga)) redirect("/google?error=invalid-property");
  // RLS limits the update to the caller's own sites.
  await getDeps().db.withOrg(orgId, (tx) =>
    tx.query(`update sites set gsc_site_url = $2, ga_property_id = $3 where id = $1`, [siteId, gsc, ga]),
  );
  revalidatePath("/google");
}
