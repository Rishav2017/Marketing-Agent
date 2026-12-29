"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getRun, resumeHook, start } from "workflow/api";
import { HookNotFoundError } from "workflow/errors";
import { requireSession, supabaseServer } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { approvalToken } from "@/src/nodes/approval";
import { ApprovalDecision, RunInput } from "@/src/schemas";
import { stopAudit as stopAuditRun } from "@/src/audit/run";
import { env } from "@/src/env";
import { disconnect } from "@/src/google/connection";
import { googleSettings } from "@/src/google/settings";
import { seoArticleWorkflow } from "@/workflows/seo-article";
import { seoAuditWorkflow } from "@/workflows/seo-audit";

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

export async function startRun(formData: FormData) {
  const { orgId } = await requireSession();
  const parsed = RunInput.safeParse({
    topic: formData.get("topic"),
    keyword: formData.get("keyword"),
    competitors: String(formData.get("competitors") ?? "")
      .split(/[\s,]+/)
      .filter(Boolean),
  });
  if (!parsed.success) redirect("/?error=invalid-input");
  const input = parsed.data;

  const { db } = getDeps();
  const [run] = await db.withOrg(orgId, (tx) =>
    tx.query<{ id: string }>(
      `insert into runs (org_id, topic, keyword, competitors) values ($1, $2, $3, $4::text::jsonb) returning id`,
      [orgId, input.topic, input.keyword, JSON.stringify(input.competitors)],
    ),
  );

  try {
    const wf = await start(seoArticleWorkflow, [orgId, run.id]);
    await db.withOrg(orgId, (tx) =>
      tx.query(`update runs set workflow_run_id = $2 where id = $1`, [run.id, wf.runId]),
    );
  } catch (err) {
    await db.withOrg(orgId, (tx) =>
      tx.query(`update runs set status = 'failed', halt_reason = 'could not start workflow' where id = $1`, [run.id]),
    );
    throw err;
  }
  redirect(`/runs/${run.id}`);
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

/** "https://www.Example.com/path" -> "example.com". Returns null if it is not a plausible domain. */
function toDomain(input: string): string | null {
  const raw = input.trim().toLowerCase();
  if (!raw) return null;
  try {
    const host = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.replace(/^www\./, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

export async function startAudit(formData: FormData) {
  const { orgId } = await requireSession();
  const domain = toDomain(String(formData.get("domain") ?? ""));
  if (!domain) redirect("/audits?error=invalid-domain");

  const { db } = getDeps();
  const auditId = await db.withOrg(orgId, async (tx) => {
    await tx.query(`insert into sites (org_id, domain) values ($1, $2) on conflict (org_id, domain) do nothing`, [
      orgId,
      domain,
    ]);
    const [site] = await tx.query<{ id: string }>(`select id from sites where domain = $1`, [domain]);
    const [audit] = await tx.query<{ id: string }>(
      `insert into audits (org_id, site_id, max_pages) values ($1, $2, $3) returning id`,
      [orgId, site.id, env().MARKIE_AUDIT_MAX_PAGES],
    );
    return audit.id;
  });

  try {
    const wf = await start(seoAuditWorkflow, [orgId, auditId]);
    await db.withOrg(orgId, (tx) =>
      tx.query(`update audits set workflow_run_id = $2 where id = $1`, [auditId, wf.runId]),
    );
  } catch (err) {
    await db.withOrg(orgId, (tx) =>
      tx.query(`update audits set status = 'failed', error = 'could not start the audit' where id = $1`, [auditId]),
    );
    throw err;
  }
  redirect(`/audits/${auditId}`);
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
