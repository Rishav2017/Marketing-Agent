import type { Db, Tx } from "../../db/client";
import { decrypt } from "../../google/crypto";
import { GROUP_COLUMNS, PLAN_COLUMNS, type GroupRow, type PlanRow } from "../run";
import { AdsRefused, type GoogleAdsApi } from "../../tools/google-ads";
import { buildOperations, type Country } from "./campaign";
import { PRACTICE_ACCOUNT } from "./connect";

export type SendCtx = {
  db: Db;
  api: GoogleAdsApi;
  encryptionKey: string;
  /** Most campaigns one organisation may send to Google Ads in 24 hours. */
  dailySends: number;
  /** Practice mode: `api` sends nothing, and the plan is recorded as a practice send. */
  practice?: boolean;
};

type Conn = { customer_id: string; customer_name: string | null; login_customer_id: string | null; refresh_token_enc: string; invalid: boolean };

/** The connected account, or why there is none to use. A practice connection is no real account: outside practice mode it connects nothing. */
export async function findAccount(tx: Tx, ctx: SendCtx): Promise<Conn | "not-connected" | "expired"> {
  const [conn] = await tx.query<Conn>(`select customer_id, customer_name, login_customer_id, refresh_token_enc, invalid from google_ads_connections where customer_id is not null`);
  if (!conn) return "not-connected";
  const practice = conn.customer_id === PRACTICE_ACCOUNT;
  if (practice !== Boolean(ctx.practice)) return "not-connected";
  return conn.invalid ? "expired" : conn;
}

const groupsOf = (tx: Tx, planId: string) => tx.query<GroupRow>(`select ${GROUP_COLUMNS} from ad_groups where plan_id = $1 order by position`, [planId]);
const request = (ctx: SendCtx, conn: Conn, plan: PlanRow, groups: GroupRow[], validateOnly: boolean) =>
  ctx.api.mutate({
    refreshToken: ctx.practice ? "practice" : decrypt(conn.refresh_token_enc, ctx.encryptionKey),
    customerId: conn.customer_id,
    loginId: conn.login_customer_id,
    operations: buildOperations(plan, groups, { customerId: conn.customer_id, country: plan.country as Country, maxCpc: plan.max_cpc === null ? null : Number(plan.max_cpc) }),
    validateOnly,
  });

export type CheckOutcome = "ok" | "not-found" | "not-connected" | "expired" | "refused";

/**
 * Asks Google Ads to check the whole approved plan without creating anything, and records the
 * answer. Sending is allowed only after a check that passed for this approval and this account.
 */
export async function checkPlan(ctx: SendCtx, orgId: string, planId: string, settings: { country: Country; maxCpc: number | null }): Promise<CheckOutcome> {
  const loaded = await ctx.db.withOrg(orgId, async (tx) => {
    const conn = await findAccount(tx, ctx);
    if (typeof conn === "string") return conn;
    const [plan] = await tx.query<PlanRow>(
      `update ad_plans set country = $2, max_cpc = $3, checked_at = null, checked_customer = null, check_error = null, send_error = null, updated_at = now()
        where id = $1 and network = 'google' and status = 'completed' and review = 'approved' and send_status is null
        returning ${PLAN_COLUMNS}`,
      [planId, settings.country, settings.maxCpc],
    );
    return plan ? { conn, plan, groups: await groupsOf(tx, planId) } : ("not-found" as const);
  });
  if (typeof loaded === "string") return loaded;

  try {
    await request(ctx, loaded.conn, loaded.plan, loaded.groups, true);
  } catch (err) {
    if (!(err instanceof AdsRefused)) throw err;
    await ctx.db.withOrg(orgId, async (tx) => {
      await tx.query(`update ad_plans set check_error = $2, updated_at = now() where id = $1`, [planId, err.message.slice(0, 400)]);
      if (err.signInNeeded) await tx.query(`update google_ads_connections set invalid = true`);
    });
    return err.signInNeeded ? "expired" : "refused";
  }
  // Recorded only if the plan is still the approval that was checked: an edit in between takes the approval back.
  await ctx.db.withOrg(orgId, (tx) =>
    tx.query(`update ad_plans set checked_at = now(), checked_customer = $2, updated_at = now() where id = $1 and review = 'approved' and date_trunc('milliseconds', decided_at) = $3::timestamptz and send_status is null`, [
      planId,
      loaded.conn.customer_id,
      loaded.plan.decided_at,
    ]),
  );
  return "ok";
}

export type SendOutcome = "sent" | "not-ready" | "not-connected" | "expired" | "daily-cap" | "refused" | "unconfirmed";

/**
 * Creates the approved, checked plan in Google Ads as a paused campaign.
 *
 * It sends exactly the stored plan and uses no model. The plan is claimed first ("sending"), so
 * it can go out once: a second press, or the same press arriving twice, finds nothing to claim.
 * When Google's answer is not clear the plan is left "unconfirmed" for a person to settle, and
 * never sent again from here.
 */
export async function sendPlan(ctx: SendCtx, who: { orgId: string; email: string }, planId: string, now = new Date()): Promise<SendOutcome> {
  const claim = await ctx.db.withOrg(who.orgId, async (tx) => {
    const conn = await findAccount(tx, ctx);
    if (typeof conn === "string") return conn;
    const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from ad_plans where send_status is not null and send_started_at > $1::timestamptz - interval '24 hours'`, [now]);
    if (n >= ctx.dailySends) return "daily-cap" as const;
    const [plan] = await tx.query<PlanRow>(
      `update ad_plans
          set send_status = 'sending', sent_via = $4, sent_by = $2, send_started_at = $3, send_error = null, updated_at = now()
        where id = $1 and network = 'google' and status = 'completed' and review = 'approved' and send_status is null
          and checked_at >= decided_at and checked_customer = $5
        returning ${PLAN_COLUMNS}`,
      // Marked as practice from the claim on, so however it ends it is never taken for a real campaign.
      [planId, who.email, now, ctx.practice ? "practice" : "api", conn.customer_id],
    );
    return plan ? { conn, plan, groups: await groupsOf(tx, planId) } : ("not-ready" as const);
  });
  if (typeof claim === "string") return claim;

  let campaign: string | null;
  try {
    ({ campaign } = await request(ctx, claim.conn, claim.plan, claim.groups, false));
  } catch (err) {
    if (err instanceof AdsRefused) {
      // A clear no: nothing was created. Back to approved, with Google's reason. It has to be checked again.
      await ctx.db.withOrg(who.orgId, async (tx) => {
        await tx.query(
          `update ad_plans set send_status = null, sent_via = null, sent_by = null, send_started_at = null, checked_at = null, checked_customer = null, send_error = $2, updated_at = now()
            where id = $1 and send_status = 'sending'`,
          [planId, err.message.slice(0, 400)],
        );
        if (err.signInNeeded) await tx.query(`update google_ads_connections set invalid = true`);
      });
      return err.signInNeeded ? "expired" : "refused";
    }
    await ctx.db.withOrg(who.orgId, (tx) =>
      tx.query(`update ad_plans set send_status = 'unconfirmed', send_error = $2, remote_customer = $3, remote_account_name = $4, updated_at = now() where id = $1 and send_status = 'sending'`, [
        planId,
        String((err as Error)?.message ?? "Google Ads did not answer.").slice(0, 400),
        claim.conn.customer_id,
        claim.conn.customer_name,
      ]),
    );
    return "unconfirmed";
  }

  await ctx.db.withOrg(who.orgId, (tx) =>
    tx.query(
      `update ad_plans set send_status = 'sent', sent_at = now(), remote_campaign = $2, remote_customer = $3, remote_account_name = $4, updated_at = now()
        where id = $1 and send_status = 'sending'`,
      // A practice send is nowhere in Google Ads: no campaign to point at.
      [planId, ctx.practice ? null : campaign, claim.conn.customer_id, claim.conn.customer_name],
    ),
  );
  return "sent";
}

/**
 * A person looked in Google Ads after an unclear answer and says which it was. "sent": the
 * campaign is there. "not-sent": it is not, so the plan may be checked and sent again.
 */
export async function settleSend(tx: Tx, planId: string, outcome: "sent" | "not-sent"): Promise<"ok" | "not-found"> {
  const rows = await tx.query<{ id: string }>(
    outcome === "sent"
      ? `update ad_plans set send_status = 'sent', sent_at = now(), send_error = null, updated_at = now() where id = $1 and send_status = 'unconfirmed' returning id`
      : `update ad_plans set send_status = null, sent_via = null, sent_by = null, send_started_at = null, remote_customer = null, remote_account_name = null,
           checked_at = null, checked_customer = null, send_error = null, updated_at = now() where id = $1 and send_status = 'unconfirmed' returning id`,
    [planId],
  );
  return rows.length ? "ok" : "not-found";
}
