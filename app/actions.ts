"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getRun, resumeHook, start } from "workflow/api";
import { HookNotFoundError } from "workflow/errors";
import { requireSession, supabaseServer } from "@/src/auth";
import { clearChat, sendMessage, type ChatResult } from "@/src/brain/chat";
import { approveProposal, dismissProposal } from "@/src/brain/proposals";
import { capabilities, getCapability } from "@/src/capabilities";
import { articleInProgress } from "@/src/article-duplicates";
import { toDomain } from "@/src/capabilities/seo-audit";
import { getDeps } from "@/src/deps";
import { addKeywords, removeKeyword } from "@/src/seo/positions";
import { approvalToken } from "@/src/nodes/approval";
import { ApprovalDecision } from "@/src/schemas";
import { stopAudit as stopAuditRun } from "@/src/audit/run";
import { stopScan as stopScanRun } from "@/src/reddit/run";
import { disconnect } from "@/src/google/connection";
import { googleSettings } from "@/src/google/settings";
import { loadFindingForArticle, sourceOf } from "@/src/handoffs/audit-to-article";
import { env } from "@/src/env";
import { isCountry } from "@/src/ads/google/campaign";
import { chooseAccount, removeConnection as removeAdsConnection } from "@/src/ads/google/connect";
import { googleAdsSettings } from "@/src/ads/google/oauth";
import { checkPlan, sendPlan, settleSend } from "@/src/ads/google/send";
import { adsSender } from "@/src/ads/google/sender";
import { chooseAssets, removeConnection as removeMetaConnection } from "@/src/ads/meta/connect";
import { refreshGoogleResults } from "@/src/ads/google/results";
import { refreshMetaResults } from "@/src/ads/meta/results";
import { checkMetaPlan, sendMetaPlan, settleMetaSend } from "@/src/ads/meta/send";
import { metaSender } from "@/src/ads/meta/sender";
import { removeMetaAd as removeMetaAdRow, saveMetaAd as saveMetaAdText, setMetaReview } from "@/src/ads/meta/run";
import { removeGroup, removeKeyword as removeGroupKeyword, saveGroupText, setPlanReview } from "@/src/ads/run";
import { facebookSettings } from "@/src/facebook/oauth";
import { choosePage } from "@/src/facebook/publish";
import { isToneOf } from "@/src/social/channel";
import { isChannelId } from "@/src/social/channels";
import { POSTERS } from "@/src/social/posters";
import { isPostStatus, rewritePost, saveEdit, setPostStatus } from "@/src/social/run";
import { cancelSchedule, dropStaleSchedules, isTimeZone, getTimeZone, schedulePost, setScheduleRun, setTimeZone, zonedToInstant } from "@/src/schedule/posts";
import { scheduledPostWorkflow } from "@/workflows/scheduled-post";
import { reconcilePostWorkflow } from "@/workflows/reconcile-post";
import { getAccessToken } from "@/src/google/connection";
import { runGaReport } from "@/src/google/analytics";
import { queryGsc } from "@/src/google/search-console";
import { syncOutcomes } from "@/src/outcomes/backfill";
import { refreshMemory } from "@/src/brand/memory";
import { saveVoice, VoiceInput } from "@/src/brand/voice";
import { CHANNELS, saveStrategy, StrategyInput } from "@/src/strategy/strategy";
import { collectSearchOutcomes } from "@/src/outcomes/search";
import { listOf, RedditProfile, saveProfile } from "@/src/reddit/profile";
import { isThreadStatus, setThreadStatus } from "@/src/reddit/status";
import { requireAdmin, researchRedirectUri } from "@/src/research/admin";
import { loadConnection, recordFailure, removeTool, savePending, saveTool } from "@/src/research/connection";
import { checkAddress, ResearchToolError } from "@/src/research/http";
import { McpClient, SignInNeeded } from "@/src/research/mcp";
import { begin } from "@/src/research/signin";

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

/**
 * Reddit: record what a person decided about a thread (saved, replied, dismissed, or new again).
 * Nothing is posted: "replied" means they replied on Reddit themselves.
 */
export async function setRedditThreadStatus(threadId: string, status: string, back: string, formData: FormData) {
  const { orgId, email } = await requireSession();
  // Only back to a Reddit page of this app.
  const page = /^\/reddit(\/[0-9a-f-]{36})?(\?[\w=&-]*)?$/i.test(back) ? back : "/reddit";
  const withError = (code: string) => `${page}${page.includes("?") ? "&" : "?"}error=${code}`;
  if (!UUID.test(threadId) || !isThreadStatus(status)) redirect(withError("invalid-input"));
  const outcome = await getDeps().db.withOrg(orgId, (tx) =>
    setThreadStatus(tx, threadId, status, email, String(formData.get("replyLink") ?? "")),
  );
  revalidatePath("/", "layout");
  redirect(outcome === "ok" ? page : withError(outcome === "reply-link" ? "reply-link" : "invalid-input"));
}

/** Brain: start what a proposal suggests. Only the fields its rule marked editable are read from the form. */
export async function approveBrainProposal(proposalId: string, formData: FormData) {
  const { orgId, email } = await requireSession();
  if (!UUID.test(proposalId)) redirect("/brain?error=not-found");
  const edits: Record<string, string> = {};
  for (const [name, value] of formData.entries()) {
    if (name.startsWith("edit.") && typeof value === "string") edits[name.slice(5)] = value;
  }
  const decision = await approveProposal(getDeps(), capabilities, orgId, proposalId, edits, email);
  revalidatePath("/", "layout");
  redirect(decision.ok ? decision.path : `/brain?error=${decision.reason}`);
}

export async function dismissBrainProposal(proposalId: string, back: string = "/brain") {
  const { orgId, email } = await requireSession();
  if (UUID.test(proposalId)) await dismissProposal(getDeps().db, orgId, proposalId, email);
  revalidatePath("/", "layout");
  // Only back to a page that lists suggestions.
  redirect(back === "/" ? "/" : "/brain");
}

/** Chat with the brain. Returns the conversation; a suggestion it makes goes to the To Do list, never straight to an agent. */
export async function sendBrainMessage(text: string): Promise<ChatResult> {
  const { orgId, email } = await requireSession();
  const deps = getDeps();
  const result = await sendMessage(deps, capabilities, orgId, String(text ?? ""), email, {
    now: new Date(),
    freshScans: await deps.threadResearch.available(),
  });
  revalidatePath("/", "layout");
  return result;
}

export async function newBrainChat(): Promise<ChatResult> {
  const { orgId } = await requireSession();
  await clearChat(getDeps().db, orgId);
  return { messages: [] };
}

const competitorsOf = (formData: FormData) =>
  String(formData.get("competitors") ?? "")
    .split(/[\s,]+/)
    .filter(Boolean);

/**
 * Where to send a person who is about to start an article that is already being
 * written, or null to go ahead. They can start it anyway from the warning.
 */
async function duplicateWarning(orgId: string, formData: FormData, back: string): Promise<string | null> {
  if (formData.get("confirm") === "yes") return null;
  const topic = String(formData.get("topic") ?? "");
  const existing = await getDeps().db.withOrg(orgId, (tx) => articleInProgress(tx, topic));
  if (!existing) return null;
  const p = new URLSearchParams({
    duplicate: existing.id,
    topic: topic.slice(0, 200),
    keyword: String(formData.get("keyword") ?? "").slice(0, 100),
    competitors: competitorsOf(formData).slice(0, 3).join("\n").slice(0, 1000),
  });
  return `${back}${back.includes("?") ? "&" : "?"}${p}`;
}

export async function startRun(formData: FormData) {
  const { orgId } = await requireSession();
  const warn = await duplicateWarning(orgId, formData, "/analytics");
  if (warn) redirect(`${warn}#new-article`);
  await startCapability(
    orgId,
    "seo-article",
    // No source here: a form can never claim a run came from an audit.
    { topic: formData.get("topic"), keyword: formData.get("keyword"), competitors: competitorsOf(formData) },
    "/analytics?error=invalid-input",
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
  const warn = await duplicateWarning(orgId, formData, `/articles/new?finding=${findingId}`);
  if (warn) redirect(warn);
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

/** Competitive analysis: look up any domain. A recent report of the same domain is shown instead of a new one. */
export async function analyseDomain(formData: FormData) {
  const { orgId } = await requireSession();
  try {
    await startCapability(orgId, "seo-domain", { domain: String(formData.get("domain") ?? "") }, "/seo/domain?error=invalid-domain");
  } catch (err) {
    // Compared by name: the capability may be a separately bundled copy of the module.
    if ((err as Error)?.name === "LookupLimitReached") redirect("/seo/domain?error=daily-limit");
    throw err;
  }
}

/** Position tracking: add keywords to watch for a domain. */
export async function trackKeywords(formData: FormData) {
  const { orgId } = await requireSession();
  const domain = toDomain(String(formData.get("domain") ?? ""));
  const keywords = String(formData.get("keywords") ?? "")
    .split(/[\n,]+/)
    .slice(0, 200);
  if (!domain || !keywords.some((k) => k.trim().length >= 2)) redirect("/seo/positions?error=invalid-input");
  const { db, seoMaxKeywords } = getDeps();
  const { skipped } = await db.withOrg(orgId, (tx) => addKeywords(tx, orgId, domain, keywords, seoMaxKeywords));
  redirect(skipped ? "/seo/positions?error=limit" : "/seo/positions");
}

export async function untrackKeyword(keywordId: string) {
  const { orgId } = await requireSession();
  if (UUID.test(keywordId)) await getDeps().db.withOrg(orgId, (tx) => removeKeyword(tx, keywordId));
  revalidatePath("/seo/positions");
}

/** Position tracking: check every tracked keyword now. */
export async function checkPositions() {
  const { orgId } = await requireSession();
  try {
    await startCapability(orgId, "seo-positions", {}, "/seo/positions?error=invalid-input");
  } catch (err) {
    if ((err as Error)?.name === "NoTrackedKeywords") redirect("/seo/positions?error=no-keywords");
    throw err;
  }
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

export async function startRedditScan(formData: FormData) {
  const { orgId } = await requireSession();
  try {
    await startCapability(orgId, "reddit-threads", { kind: formData.get("kind") ?? undefined }, "/reddit?error=invalid-input");
  } catch (err) {
    // Compared by name: the capability may be a separately bundled copy of the module.
    const refused = { NoRedditProfile: "no-profile", FreshUnavailable: "fresh-unavailable", ResearchLimitReached: "daily-limit" }[
      String((err as Error)?.name)
    ];
    if (refused) redirect(`/reddit?error=${refused}`);
    throw err;
  }
}

/** Stop a Reddit scan that is still working. Threads it already rated keep their scores. */
export async function stopRedditScan(scanId: string) {
  const { orgId } = await requireSession();
  if (!UUID.test(scanId)) redirect("/reddit?error=invalid-input");
  // RLS limits this to the caller's own scans.
  const stopped = await stopScanRun({ db: getDeps().db, orgId, scanId });
  if (stopped?.workflowRunId) {
    await getRun(stopped.workflowRunId)
      .cancel()
      .catch(() => {}); // already finished
  }
  revalidatePath(`/reddit/${scanId}`);
  revalidatePath("/reddit");
}

/** The network a posts action is for (LinkedIn, Facebook). The id arrives with the request, so it is checked. */
const posterOf = (channelId: string) => {
  if (!isChannelId(channelId)) redirect("/");
  return POSTERS[channelId];
};

/** Only back to that network's page of this app. */
const socialBack = (path: string, back: string) => {
  const page = new RegExp(`^${path}(\\?[\\w=&-]*)?$`, "i").test(back) ? back.replace(/([?&])(error|done)=[\w-]*&?/g, "$1").replace(/[?&]$/, "") : path;
  return (key: "error" | "done", code: string) => `${page}${page.includes("?") ? "&" : "?"}${key}=${code}`;
};

// Compared by name: the capability may be a separately bundled copy of the module.
const refusedDrafts = (err: unknown) => ({ NoProductProfile: "no-profile", DraftLimitReached: "daily-limit" })[String((err as Error)?.name)];

/** Posts: ask for a batch of drafts. Nothing is posted. */
export async function startSocialBatch(channelId: string, formData: FormData) {
  const { orgId } = await requireSession();
  const { capabilityId, path } = posterOf(channelId);
  const raw = { count: formData.get("count") ?? undefined, tone: formData.get("tone") ?? undefined, topic: String(formData.get("topic") ?? "") };
  try {
    await startCapability(orgId, capabilityId, raw, `${path}?error=invalid-input`);
  } catch (err) {
    const refused = refusedDrafts(err);
    if (refused) redirect(`${path}?error=${refused}`);
    throw err;
  }
}

/**
 * Posts: have one network's agent write its own version of a post from another network.
 * The text is read from the stored post, never from the request. One draft comes back, for review like any other.
 */
export async function crossPostSocial(fromId: string, toId: string, postId: string, back: string) {
  const { orgId } = await requireSession();
  const from = posterOf(fromId);
  const target = posterOf(toId);
  const to = socialBack(from.path, back);
  if (!UUID.test(postId) || from === target) redirect(to("error", "invalid-input"));
  const found = await getDeps().db.withOrg(orgId, async (tx) => {
    const [post] = await tx.query<{ body: string; angle: string }>(`select body, angle from ${from.channel.posts} where id = $1 and status <> 'dismissed'`, [postId]);
    const [busy] = await tx.query<{ id: string }>(`select id from ${target.channel.batches} where status in ('queued', 'drafting') limit 1`);
    return { post, busy: Boolean(busy) };
  });
  if (!found.post) redirect(to("error", "invalid-input"));
  // A batch already being written would be returned as it is, and this post would not be reworded.
  if (found.busy) redirect(to("error", "cross-busy"));
  try {
    await startCapability(orgId, target.capabilityId, { count: 1, adaptFrom: found.post.body, topic: found.post.angle.slice(0, 200) }, to("error", "invalid-input"));
  } catch (err) {
    const refused = refusedDrafts(err);
    if (refused) redirect(to("error", refused));
    throw err;
  }
}

/** Posts: keep a person's own wording for a post. */
export async function saveSocialPost(channelId: string, postId: string, back: string, formData: FormData) {
  const { orgId } = await requireSession();
  const { channel, path } = posterOf(channelId);
  const to = socialBack(path, back);
  if (!UUID.test(postId)) redirect(to("error", "invalid-input"));
  const outcome = await getDeps().db.withOrg(orgId, (tx) => saveEdit(tx, channel, postId, String(formData.get("body") ?? "")));
  await unschedule(orgId, channelId);
  revalidatePath(path);
  redirect(outcome === "ok" ? to("done", "saved") : to("error", outcome === "invalid" ? "length" : "invalid-input"));
}

/** Posts: have the agent rewrite one draft in a tone. One more model call. */
export async function rewriteSocialPost(channelId: string, postId: string, tone: string, back: string) {
  const { orgId } = await requireSession();
  const { channel, path } = posterOf(channelId);
  const to = socialBack(path, back);
  if (!UUID.test(postId) || !isToneOf(channel, tone)) redirect(to("error", "invalid-input"));
  const { db, model, limits, prices } = getDeps();
  const outcome = await rewritePost({ db, model, limits, prices, orgId, channel }, postId, tone);
  revalidatePath(path);
  const failed = { "not-found": "invalid-input", limit: "rewrite-limit", budget: "budget", failed: "rewrite-failed" }[outcome as string];
  redirect(failed ? to("error", failed) : to("done", "rewritten"));
}

/**
 * Posts: record what a person decided about a draft (approved, posted, dismissed, or a draft again).
 * Nothing is posted: "posted" means they posted it on the network themselves.
 */
export async function setSocialPostStatus(channelId: string, postId: string, status: string, back: string, formData: FormData) {
  const { orgId, email } = await requireSession();
  const { channel, path } = posterOf(channelId);
  const to = socialBack(path, back);
  if (!UUID.test(postId) || !isPostStatus(status)) redirect(to("error", "invalid-input"));
  const outcome = await getDeps().db.withOrg(orgId, (tx) => setPostStatus(tx, channel, postId, status, email, String(formData.get("postLink") ?? "")));
  await unschedule(orgId, channelId);
  revalidatePath("/", "layout");
  redirect(outcome === "ok" ? to("done", status) : to("error", outcome === "post-link" ? "post-link" : "invalid-input"));
}

/**
 * Posts: send one approved post to the connected account (a person's LinkedIn, the organisation's Facebook Page).
 * Sends exactly the approved text; no model is involved.
 */
export async function publishSocialPost(channelId: string, postId: string, back: string, formData: FormData) {
  const { orgId, userId, email } = await requireSession();
  const poster = posterOf(channelId);
  const to = socialBack(poster.path, back);
  if (!UUID.test(postId)) redirect(to("error", "invalid-input"));
  const outcome = await poster.publish({ orgId, userId, email }, postId, formData.get("simulate"));
  // No clear answer: look for the post on the network over the next half hour (read-only; it is never sent again).
  let looking = false;
  if (outcome === "unconfirmed" && poster.reconcile) {
    looking = await start(reconcilePostWorkflow, [orgId, poster.channel.id, postId]).then(() => true, () => false);
  }
  await unschedule(orgId, channelId);
  revalidatePath("/", "layout");
  const failed = {
    "not-configured": "not-configured",
    "not-found": "post-gone",
    "not-connected": "not-connected",
    expired: "connect-expired",
    "daily-cap": "post-cap",
    "rate-limited": "post-limited",
    rejected: "post-rejected",
    // A practice post is nowhere to be found, so nothing is promised about looking.
    unconfirmed: looking && !formData.get("simulate") ? "post-unconfirmed-looking" : "post-unconfirmed",
  }[outcome as string];
  redirect(failed ? to("error", failed) : `${poster.path}?show=posted&done=published`);
}

/** Stops the workflows that were waiting for times that no longer stand. The row already says so; this only tidies up. */
async function stopWaiting(runIds: string[]) {
  for (const id of runIds) {
    await getRun(id)
      .cancel({ cancelReason: "The post was taken off the schedule" })
      .catch(() => {});
  }
}

/** Takes off the schedule every post of a network that is no longer approved. */
async function unschedule(orgId: string, channelId: string) {
  if (!isChannelId(channelId)) return;
  await stopWaiting(await getDeps().db.withOrg(orgId, (tx) => dropStaleSchedules(tx, channelId)));
}

/**
 * Posts: set the time an approved post goes out. The time is read on the organisation's clock.
 * Nothing is sent now: a durable workflow waits, then posts exactly the approved text.
 */
export async function scheduleSocialPost(channelId: string, postId: string, back: string, formData: FormData) {
  const { orgId, userId, email } = await requireSession();
  const poster = posterOf(channelId);
  const to = socialBack(poster.path, back);
  if (!UUID.test(postId)) redirect(to("error", "invalid-input"));
  const { db } = getDeps();
  const now = new Date();
  const outcome = await db.withOrg(orgId, async (tx) => {
    const runAt = zonedToInstant(String(formData.get("when") ?? ""), await getTimeZone(tx));
    return runAt ? { runAt, result: await schedulePost(tx, { orgId, userId, email }, poster.channel.id, postId, runAt, now) } : null;
  });
  if (!outcome) redirect(to("error", "schedule-time"));
  const { result, runAt } = outcome;
  if (typeof result === "string") redirect(to("error", { "not-approved": "post-gone", past: "schedule-past", "too-far": "schedule-far" }[result]));
  await stopWaiting(result.replaced);
  const run = await start(scheduledPostWorkflow, [orgId, result.id, runAt.toISOString()]);
  await db.withOrg(orgId, (tx) => setScheduleRun(tx, result.id, run.runId));
  revalidatePath("/", "layout");
  redirect(to("done", "scheduled"));
}

/** Posts: take a post off the schedule. It stays approved. */
export async function cancelScheduledPost(channelId: string, postId: string, back: string) {
  const { orgId } = await requireSession();
  const poster = posterOf(channelId);
  const to = socialBack(poster.path, back);
  if (!UUID.test(postId)) redirect(to("error", "invalid-input"));
  await stopWaiting(await getDeps().db.withOrg(orgId, (tx) => cancelSchedule(tx, poster.channel.id, postId)));
  revalidatePath("/", "layout");
  redirect(to("done", "unscheduled"));
}

/** Calendar: the time zone the organisation's calendar and schedules are read in. Times already set keep their instant. */
export async function setOrgTimeZone(formData: FormData) {
  const { orgId } = await requireSession();
  const timeZone = formData.get("timezone");
  if (!isTimeZone(timeZone)) redirect("/calendar?error=timezone");
  await getDeps().db.withOrg(orgId, (tx) => setTimeZone(tx, orgId, timeZone));
  revalidatePath("/", "layout");
  redirect("/calendar?done=timezone");
}

/**
 * Strategy: save a new version. It guides the order of the brain's suggestions and which channels
 * get any; it starts nothing and caps no spending.
 */
export async function saveOrgStrategy(formData: FormData) {
  const { orgId, email } = await requireSession();
  const text = (name: string) => String(formData.get(name) ?? "");
  const parsed = StrategyInput.safeParse({
    goal: text("goal"),
    target: text("target"),
    split: Object.fromEntries(CHANNELS.map((c) => [c, /^\d{1,3}$/.test(text(`split_${c}`).trim()) ? Number(text(`split_${c}`)) : -1])),
    audienceRole: text("audienceRole"),
    audienceCompany: text("audienceCompany"),
    audienceProblem: text("audienceProblem"),
    positioning: text("positioning"),
  });
  if (!parsed.success) redirect(`/context?error=${parsed.error.issues.some((i) => i.path[0] === "split") ? "split" : "strategy"}#strategy`);
  await getDeps().db.withOrg(orgId, (tx) => saveStrategy(tx, orgId, parsed.data, email));
  revalidatePath("/", "layout");
  redirect("/context?done=strategy#strategy");
}

/** Brand voice: saves the organisation's guide as a new version. The writing steps read the newest one. */
export async function saveOrgVoice(formData: FormData) {
  const { orgId, email } = await requireSession();
  const parsed = VoiceInput.safeParse({
    guide: String(formData.get("guide") ?? ""),
    always: String(formData.get("always") ?? "").split("\n"),
    never: String(formData.get("never") ?? "").split("\n"),
  });
  if (!parsed.success) redirect("/context?error=voice#brand");
  await getDeps().db.withOrg(orgId, (tx) => saveVoice(tx, orgId, parsed.data, email));
  revalidatePath("/context");
  redirect("/context?done=voice#brand");
}

/**
 * Outcomes: bring the record of what published things did up to date. From Markie's own tables
 * always; from Search Console and Analytics too when Google is connected. Read-only towards
 * Google, no model call, and safe to press again: each measurement replaces itself.
 */
export async function updateOutcomes() {
  const { orgId } = await requireSession();
  const { db } = getDeps();
  const own = await db.withOrg(orgId, (tx) => syncOutcomes(tx, orgId));
  let search = "none";
  const settings = googleSettings();
  const token = settings ? await getAccessToken(db, settings, orgId).catch(() => null) : null;
  if (token) {
    const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
    const report = await db.withOrg(orgId, (tx) =>
      collectSearchOutcomes(tx, orgId, { gsc: (site, query) => queryGsc(token, site, query), ga: (property, req) => runGaReport(token, property, req) }, { from: iso(30), to: iso(1) }),
    );
    search = report.failed.length ? "partly" : "ok";
  }
  // What the writing steps remember is rebuilt from the outcomes just recorded (code only, no model).
  await db.withOrg(orgId, (tx) => refreshMemory(tx, orgId, new Date()));
  revalidatePath("/analytics");
  redirect(`/analytics?outcomes=${own.written}&search=${search}#outcomes`);
}

/** Posts: forget the connection to the network. */
export async function disconnectSocial(channelId: string) {
  const { orgId, userId, email } = await requireSession();
  const poster = posterOf(channelId);
  await poster.disconnect({ orgId, userId, email });
  revalidatePath(poster.path);
  redirect(`${poster.path}?done=disconnected`);
}

/** Facebook: the person picks which of their Pages Markie may post to. */
export async function chooseFacebookPage(pageId: string) {
  const { orgId, userId } = await requireSession();
  const settings = facebookSettings();
  if (!settings || settings.practice) redirect("/facebook?error=not-configured");
  if (!/^\d{1,30}$/.test(pageId)) redirect("/facebook?error=invalid-input");
  let outcome: string;
  try {
    outcome = await choosePage(getDeps().db, settings.oauth, settings.encryptionKey, { orgId, userId }, pageId);
  } catch {
    outcome = "failed";
  }
  revalidatePath("/facebook");
  redirect(outcome === "connected" ? "/facebook?done=connected" : "/facebook?error=connect-failed");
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

const RESEARCH_PAGE = "/admin/research-tool";

/** Admin only: which research tool every organisation's "new threads" scans use. */
export async function saveResearchTool(formData: FormData) {
  const admin = await requireAdmin();
  const key = env().MARKIE_ENCRYPTION_KEY;
  if (!key) redirect(`${RESEARCH_PAGE}?error=not-configured`);
  const auth = String(formData.get("auth") ?? "");
  const accessKey = String(formData.get("accessKey") ?? "").trim();
  let address: string;
  try {
    address = checkAddress(String(formData.get("address") ?? "").trim()).toString();
  } catch {
    redirect(`${RESEARCH_PAGE}?error=address`);
  }
  if (auth !== "none" && auth !== "key" && auth !== "oauth") redirect(`${RESEARCH_PAGE}?error=address`);
  // A key must be plain ASCII to go in a header.
  if (auth === "key" && (!accessKey || accessKey.length > 4000 || /[^\x21-\x7e]/.test(accessKey))) {
    redirect(`${RESEARCH_PAGE}?error=key`);
  }
  await saveTool(getDeps().db, key, { address, auth, accessKey: auth === "key" ? accessKey : undefined, by: admin.email });
  redirect(`${RESEARCH_PAGE}?saved=1`);
}

/** Admin only: start the tool's own sign-in. The admin's password never reaches Markie. */
export async function signInToResearchTool() {
  const admin = await requireAdmin();
  const key = env().MARKIE_ENCRYPTION_KEY;
  if (!key) redirect(`${RESEARCH_PAGE}?error=not-configured`);
  const { db } = getDeps();
  const connection = await loadConnection(db, key);
  if (!connection || connection.auth !== "oauth") redirect(`${RESEARCH_PAGE}?error=address`);

  let target: string;
  try {
    // Ask without a token, to learn where the tool wants us to sign in.
    let challenge = "";
    try {
      await new McpClient(connection.address, () => null).start(15_000);
    } catch (err) {
      if (!(err instanceof SignInNeeded)) throw err;
      challenge = err.challenge;
    }
    const started = await begin(connection.address, challenge, researchRedirectUri(), admin.email);
    await savePending(db, key, started.pending);
    target = started.url;
  } catch (err) {
    if (!(err instanceof ResearchToolError)) throw err;
    await recordFailure(db, err.message, false);
    redirect(`${RESEARCH_PAGE}?error=sign-in`);
  }
  redirect(target);
}

/** Admin only: one real search, to see that the tool answers. */
export async function testResearchTool() {
  await requireAdmin();
  const { threadResearch } = getDeps();
  let found: number;
  try {
    found = (await threadResearch.search({ terms: "best project management tool", subreddit: null, period: "week", limit: 10 })).length;
  } catch {
    // The reason is recorded on the connection, where the page shows it.
    redirect(`${RESEARCH_PAGE}?error=test`);
  }
  redirect(`${RESEARCH_PAGE}?tested=${found}`);
}

export async function removeResearchTool() {
  await requireAdmin();
  await removeTool(getDeps().db);
  redirect(`${RESEARCH_PAGE}?removed=1`);
}

/** Only back to the Ads page of this app. */
const adsBack = (back: string) => {
  const page = /^\/ads(\?plan=[0-9a-f-]{36})?$/i.test(back) ? back : "/ads";
  return (key: "error" | "done", code: string) => `${page}${page.includes("?") ? "&" : "?"}${key}=${code}`;
};

/** Ads: ask for a Google Search campaign plan. Nothing is sent to any ad account. */
export async function startAdsPlan(formData: FormData) {
  const { orgId } = await requireSession();
  const raw = {
    pageUrl: String(formData.get("pageUrl") ?? ""),
    offer: String(formData.get("offer") ?? ""),
    conversion: String(formData.get("conversion") ?? ""),
    dailyBudget: formData.get("dailyBudget") ?? undefined,
    matchType: formData.get("matchType") ?? undefined,
  };
  try {
    await startCapability(orgId, "ads-plan", raw, "/ads?error=invalid-input");
  } catch (err) {
    // Compared by name: the capability may be a separately bundled copy of the module.
    const refused = { NoProductProfile: "no-profile", PlanLimitReached: "daily-limit" }[String((err as Error)?.name)];
    if (refused) redirect(`/ads?error=${refused}`);
    throw err;
  }
}

/** Ads: keep a person's own headlines and descriptions for an ad group. */
export async function saveAdGroup(groupId: string, back: string, formData: FormData) {
  const { orgId } = await requireSession();
  const to = adsBack(back);
  if (!UUID.test(groupId)) redirect(to("error", "invalid-input"));
  const outcome = await getDeps().db.withOrg(orgId, (tx) =>
    saveGroupText(tx, groupId, { headlines: String(formData.get("headlines") ?? ""), descriptions: String(formData.get("descriptions") ?? "") }),
  );
  revalidatePath("/ads");
  redirect(outcome === "ok" ? to("done", "saved") : to("error", outcome === "not-found" ? "invalid-input" : outcome));
}

/** Ads: take one keyword out of an ad group. */
export async function removeAdKeyword(groupId: string, keyword: string, back: string) {
  const { orgId } = await requireSession();
  const to = adsBack(back);
  if (!UUID.test(groupId)) redirect(to("error", "invalid-input"));
  const outcome = await getDeps().db.withOrg(orgId, (tx) => removeGroupKeyword(tx, groupId, keyword.slice(0, 200)));
  revalidatePath("/ads");
  redirect(outcome === "ok" ? to("done", "removed") : to("error", outcome === "last" ? "last" : "invalid-input"));
}

/** Ads: remove a whole ad group from a plan. */
export async function removeAdGroup(groupId: string, back: string) {
  const { orgId } = await requireSession();
  const to = adsBack(back);
  if (!UUID.test(groupId)) redirect(to("error", "invalid-input"));
  const outcome = await getDeps().db.withOrg(orgId, (tx) => removeGroup(tx, groupId));
  revalidatePath("/ads");
  redirect(outcome === "ok" ? to("done", "removed") : to("error", outcome === "last" ? "last" : "invalid-input"));
}

/** Ads: approve a plan (which allows its download) or take the approval back. Approving runs nothing. */
export async function setAdPlanReview(planId: string, review: string) {
  const { orgId, email } = await requireSession();
  if (!UUID.test(planId) || (review !== "approved" && review !== "draft")) redirect("/ads?error=invalid-input");
  const outcome = await getDeps().db.withOrg(orgId, (tx) => setPlanReview(tx, planId, review, email));
  revalidatePath("/", "layout");
  redirect(outcome === "ok" ? `/ads?plan=${planId}&done=${review}` : `/ads?plan=${planId}&error=invalid-input`);
}

/** Ads: use one of the Google Ads accounts offered after the sign-in. */
export async function chooseGoogleAdsAccount(formData: FormData) {
  const { orgId } = await requireSession();
  const accountId = String(formData.get("accountId") ?? "");
  const outcome = /^\d{1,12}$/.test(accountId) ? await getDeps().db.withOrg(orgId, (tx) => chooseAccount(tx, accountId)) : "not-found";
  revalidatePath("/ads");
  redirect(outcome === "connected" ? "/ads?done=connected" : "/ads?error=invalid-input");
}

/** Ads: forget the Google Ads sign-in. Campaigns already created stay in Google Ads. */
export async function disconnectGoogleAds() {
  const { orgId } = await requireSession();
  const settings = googleAdsSettings();
  if (!settings) redirect("/ads?error=not-configured");
  await removeAdsConnection(getDeps().db, settings.practice ? null : settings.oauth, settings.encryptionKey, orgId);
  revalidatePath("/ads");
  redirect("/ads?done=disconnected");
}

/** Ads: ask Google Ads to check an approved plan. Nothing is created. */
export async function checkAdPlan(planId: string, formData: FormData) {
  const { orgId } = await requireSession();
  if (!UUID.test(planId)) redirect("/ads?error=invalid-input");
  const to = (q: string) => `/ads?plan=${planId}&${q}`;
  const country = formData.get("country");
  const typed = String(formData.get("maxCpc") ?? "").trim();
  const maxCpc = typed === "" ? null : Math.round(Number(typed) * 100) / 100;
  if (!isCountry(country) || (maxCpc !== null && !(maxCpc >= 0.01 && maxCpc <= 1000))) redirect(to("error=invalid-input"));
  const sender = adsSender();
  if (!sender) redirect(to("error=not-configured"));
  const outcome = await checkPlan(sender.ctx, orgId, planId, { country, maxCpc });
  revalidatePath("/ads");
  redirect(outcome === "ok" ? to("done=checked") : to(`error=${{ "not-found": "send-not-ready", "not-connected": "send-not-connected", expired: "send-expired", refused: "check-refused" }[outcome]}`));
}

/** Ads: create the approved, checked plan in Google Ads as a paused campaign. Once only. */
export async function sendAdPlan(planId: string) {
  const { orgId, email } = await requireSession();
  if (!UUID.test(planId)) redirect("/ads?error=invalid-input");
  const to = (q: string) => `/ads?plan=${planId}&${q}`;
  const sender = adsSender();
  if (!sender) redirect(to("error=not-configured"));
  const outcome = await sendPlan(sender.ctx, { orgId, email }, planId);
  revalidatePath("/ads");
  const errors = { "not-ready": "send-not-ready", "not-connected": "send-not-connected", expired: "send-expired", "daily-cap": "send-cap", refused: "send-refused", unconfirmed: "send-unconfirmed" };
  redirect(outcome === "sent" ? to("done=sent") : to(`error=${errors[outcome]}`));
}

/** Ads: after an unclear answer from Google, a person says whether the campaign is in Google Ads. */
export async function settleAdPlan(planId: string, outcome: string) {
  const { orgId } = await requireSession();
  if (!UUID.test(planId) || (outcome !== "sent" && outcome !== "not-sent")) redirect("/ads?error=invalid-input");
  const result = await getDeps().db.withOrg(orgId, (tx) => settleSend(tx, planId, outcome));
  revalidatePath("/ads");
  redirect(result === "ok" ? `/ads?plan=${planId}&done=settled` : `/ads?plan=${planId}&error=invalid-input`);
}

/** Only back to the Meta ads page of this app. */
const metaBack = (back: string) => {
  const page = /^\/ads\/meta(\?plan=[0-9a-f-]{36})?$/i.test(back) ? back : "/ads/meta";
  return (key: "error" | "done", code: string) => `${page}${page.includes("?") ? "&" : "?"}${key}=${code}`;
};

/** Meta ads: ask for an image ad's text in a few variations. Nothing is sent to any ad account. */
export async function startMetaAdsPlan(formData: FormData) {
  const { orgId } = await requireSession();
  const raw = {
    pageUrl: String(formData.get("pageUrl") ?? ""),
    offer: String(formData.get("offer") ?? ""),
    conversion: String(formData.get("conversion") ?? ""),
    dailyBudget: formData.get("dailyBudget") ?? undefined,
    country: formData.get("country") ?? undefined,
    cta: formData.get("cta") ?? undefined,
  };
  try {
    await startCapability(orgId, "meta-ads-plan", raw, "/ads/meta?error=invalid-input");
  } catch (err) {
    // Compared by name: the capability may be a separately bundled copy of the module.
    const refused = { NoProductProfile: "no-profile", PlanLimitReached: "daily-limit" }[String((err as Error)?.name)];
    if (refused) redirect(`/ads/meta?error=${refused}`);
    throw err;
  }
}

/** Meta ads: keep a person's own text for one variation. */
export async function saveMetaAd(adId: string, back: string, formData: FormData) {
  const { orgId } = await requireSession();
  const to = metaBack(back);
  if (!UUID.test(adId)) redirect(to("error", "invalid-input"));
  const outcome = await getDeps().db.withOrg(orgId, (tx) =>
    saveMetaAdText(tx, adId, { primaryText: String(formData.get("primaryText") ?? ""), headline: String(formData.get("headline") ?? ""), description: String(formData.get("description") ?? "") }),
  );
  revalidatePath("/ads/meta");
  redirect(outcome === "ok" ? to("done", "saved") : to("error", outcome === "not-found" ? "invalid-input" : outcome));
}

/** Meta ads: remove one variation from a plan. */
export async function removeMetaAd(adId: string, back: string) {
  const { orgId } = await requireSession();
  const to = metaBack(back);
  if (!UUID.test(adId)) redirect(to("error", "invalid-input"));
  const outcome = await getDeps().db.withOrg(orgId, (tx) => removeMetaAdRow(tx, adId));
  revalidatePath("/ads/meta");
  redirect(outcome === "ok" ? to("done", "removed") : to("error", outcome === "last" || outcome === "locked" ? outcome : "invalid-input"));
}

/** Meta ads: approve a plan or take the approval back. Approving runs nothing and sends nothing. */
export async function setMetaAdPlanReview(planId: string, review: string) {
  const { orgId, email } = await requireSession();
  if (!UUID.test(planId) || (review !== "approved" && review !== "draft")) redirect("/ads/meta?error=invalid-input");
  const outcome = await getDeps().db.withOrg(orgId, (tx) => setMetaReview(tx, planId, review, email));
  revalidatePath("/", "layout");
  redirect(outcome === "ok" ? `/ads/meta?plan=${planId}&done=${review}` : `/ads/meta?plan=${planId}&error=${outcome === "no-image" || outcome === "locked" ? outcome : "invalid-input"}`);
}

/** Meta ads: use one of the ad accounts and one of the Pages offered after the sign-in. */
export async function chooseMetaAdsAssets(formData: FormData) {
  const { orgId } = await requireSession();
  const accountId = String(formData.get("accountId") ?? "");
  const pageId = String(formData.get("pageId") ?? "");
  const outcome = /^\d{1,30}$/.test(accountId) && /^\d{1,30}$/.test(pageId) ? await getDeps().db.withOrg(orgId, (tx) => chooseAssets(tx, accountId, pageId)) : "not-found";
  revalidatePath("/ads/meta");
  redirect(outcome === "connected" ? "/ads/meta?done=connected" : "/ads/meta?error=invalid-input");
}

/** Meta ads: forget the Facebook sign-in. Campaigns already created stay in Meta. */
export async function disconnectMetaAds() {
  const { orgId } = await requireSession();
  await getDeps().db.withOrg(orgId, (tx) => removeMetaConnection(tx));
  revalidatePath("/ads/meta");
  redirect("/ads/meta?done=disconnected");
}

/** Meta ads: ask Meta to check an approved plan's campaign. Nothing is created. */
export async function checkMetaAdPlan(planId: string) {
  const { orgId } = await requireSession();
  if (!UUID.test(planId)) redirect("/ads/meta?error=invalid-input");
  const to = (q: string) => `/ads/meta?plan=${planId}&${q}`;
  const sender = metaSender();
  if (!sender) redirect(to("error=not-configured"));
  const outcome = await checkMetaPlan(sender.ctx, orgId, planId);
  revalidatePath("/ads/meta");
  redirect(outcome === "ok" ? to("done=checked") : to(`error=${{ "not-found": "send-not-ready", "not-connected": "send-not-connected", expired: "send-expired", refused: "check-refused" }[outcome]}`));
}

/** Meta ads: create the approved, checked plan in the Meta ad account, paused, or continue a send that stopped. */
export async function sendMetaAdPlan(planId: string) {
  const { orgId, email } = await requireSession();
  if (!UUID.test(planId)) redirect("/ads/meta?error=invalid-input");
  const to = (q: string) => `/ads/meta?plan=${planId}&${q}`;
  const sender = metaSender();
  if (!sender) redirect(to("error=not-configured"));
  const outcome = await sendMetaPlan(sender.ctx, { orgId, email }, planId);
  revalidatePath("/ads/meta");
  const errors = { "not-ready": "send-not-ready", "not-connected": "send-not-connected", expired: "send-expired", "daily-cap": "send-cap", refused: "send-refused", stopped: "send-stopped", unconfirmed: "send-unconfirmed" };
  redirect(outcome === "sent" ? to("done=sent") : to(`error=${errors[outcome]}`));
}

/** Meta ads: a person ends a send that stopped part-way or got no clear answer. */
export async function settleMetaAdPlan(planId: string, outcome: string) {
  const { orgId } = await requireSession();
  if (!UUID.test(planId) || (outcome !== "sent" && outcome !== "not-sent")) redirect("/ads/meta?error=invalid-input");
  const result = await getDeps().db.withOrg(orgId, (tx) => settleMetaSend(tx, planId, outcome));
  revalidatePath("/ads/meta");
  redirect(result === "ok" ? `/ads/meta?plan=${planId}&done=${outcome === "sent" ? "settled" : "gave-up"}` : `/ads/meta?plan=${planId}&error=invalid-input`);
}

const RESULTS_ERRORS = { "not-found": "invalid-input", "too-soon": "results-soon", "not-connected": "send-not-connected", expired: "send-expired", "other-account": "results-account", refused: "results-refused", "no-answer": "results-no-answer" };

/** Ads: read how a campaign Markie created in Google Ads is doing. Read-only. */
export async function refreshAdResults(planId: string) {
  const { orgId } = await requireSession();
  if (!UUID.test(planId)) redirect("/ads?error=invalid-input");
  const to = (q: string) => `/ads?plan=${planId}&${q}`;
  const sender = adsSender();
  if (!sender) redirect(to("error=not-configured"));
  const outcome = await refreshGoogleResults(sender.ctx, orgId, planId);
  revalidatePath("/ads");
  redirect(outcome === "ok" ? to("done=results") : to(`error=${RESULTS_ERRORS[outcome]}`));
}

/** Meta ads: read how a campaign Markie created in Meta is doing. Read-only. */
export async function refreshMetaAdResults(planId: string) {
  const { orgId } = await requireSession();
  if (!UUID.test(planId)) redirect("/ads/meta?error=invalid-input");
  const to = (q: string) => `/ads/meta?plan=${planId}&${q}`;
  const sender = metaSender();
  if (!sender) redirect(to("error=not-configured"));
  const outcome = await refreshMetaResults(sender.ctx, orgId, planId);
  revalidatePath("/ads/meta");
  redirect(outcome === "ok" ? to("done=results") : to(`error=${RESULTS_ERRORS[outcome]}`));
}
