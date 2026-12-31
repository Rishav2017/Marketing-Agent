import { randomUUID } from "node:crypto";
import type { Db, Tx } from "../../db/client";
import { decrypt } from "../../google/crypto";
import { AdsRefused } from "../../tools/google-ads";
import { PLAN_COLUMNS, type PlanRow } from "../run";
import type { CreateKind, MetaAdsApi, Params } from "../../tools/meta-ads";
import { adParams, adSetParams, campaignParams, creativeParams } from "./campaign";
import { PRACTICE_ACCOUNT } from "./connect";
import { loadImage, type MetaAdRow } from "./run";

export type MetaSendCtx = {
  db: Db;
  api: MetaAdsApi;
  encryptionKey: string;
  /** Most campaigns one organisation may send to an ad platform in 24 hours. */
  dailySends: number;
  /** Practice mode: `api` sends nothing, and the plan is recorded as a practice send. */
  practice?: boolean;
};

/**
 * Meta remembers an idempotency key for 7 days. A send may be continued only inside that time,
 * with a day to spare; after it a person looks in Ads Manager and says what is there.
 */
export const CONTINUE_DAYS = 6;

/** What has been created so far. Saved after every step, so nothing is ever created twice. */
export type Progress = { attempt: string; tries: Record<string, number>; campaign?: string; adset?: string; imageHash?: string; ads: Record<string, { creative?: string; ad?: string }> };

type Conn = { account_id: string; account_name: string | null; currency: string | null; page_id: string; token_enc: string; invalid: boolean };

/** The connected account, or why there is none to use. A practice connection is no real account: outside practice mode it connects nothing. */
export async function findAccount(tx: Tx, ctx: MetaSendCtx): Promise<Conn | "not-connected" | "expired"> {
  const [conn] = await tx.query<Conn>(`select account_id, account_name, currency, page_id, token_enc, invalid from meta_ads_connections where account_id is not null`);
  if (!conn) return "not-connected";
  if ((conn.account_id === PRACTICE_ACCOUNT) !== Boolean(ctx.practice)) return "not-connected";
  return conn.invalid ? "expired" : conn;
}
export const tokenOf = (ctx: MetaSendCtx, conn: Conn) => (ctx.practice ? "practice" : decrypt(conn.token_enc, ctx.encryptionKey));
const adsOf = (tx: Tx, planId: string) => tx.query<MetaAdRow>(`select id, plan_id, position, primary_text, headline, description, checks, edited from meta_ads where plan_id = $1 order by position`, [planId]);

export type CheckOutcome = "ok" | "not-found" | "not-connected" | "expired" | "refused";

/**
 * Asks Meta to check the approved plan's campaign without creating anything, and records the
 * answer. Meta can only check the first request this way: an ad set is checked against a real
 * campaign, so the later steps are checked when they are created.
 */
export async function checkMetaPlan(ctx: MetaSendCtx, orgId: string, planId: string): Promise<CheckOutcome> {
  const loaded = await ctx.db.withOrg(orgId, async (tx) => {
    const conn = await findAccount(tx, ctx);
    if (typeof conn === "string") return conn;
    const [plan] = await tx.query<PlanRow>(
      `update ad_plans set checked_at = null, checked_customer = null, check_error = null, send_error = null, updated_at = now()
        where id = $1 and network = 'meta' and status = 'completed' and review = 'approved' and send_status is null
          and exists (select 1 from meta_ads a where a.plan_id = ad_plans.id) and exists (select 1 from meta_ad_images i where i.plan_id = ad_plans.id)
        returning ${PLAN_COLUMNS}`,
      [planId],
    );
    return plan ? { conn, plan } : ("not-found" as const);
  });
  if (typeof loaded === "string") return loaded;

  try {
    await ctx.api.validateCampaign(tokenOf(ctx, loaded.conn), loaded.conn.account_id, campaignParams(loaded.plan));
  } catch (err) {
    if (!(err instanceof AdsRefused)) throw err;
    await ctx.db.withOrg(orgId, async (tx) => {
      await tx.query(`update ad_plans set check_error = $2, updated_at = now() where id = $1`, [planId, err.message.slice(0, 400)]);
      if (err.signInNeeded) await tx.query(`update meta_ads_connections set invalid = true`);
    });
    return err.signInNeeded ? "expired" : "refused";
  }
  await ctx.db.withOrg(orgId, (tx) =>
    tx.query(`update ad_plans set checked_at = now(), checked_customer = $2, updated_at = now() where id = $1 and review = 'approved' and date_trunc('milliseconds', decided_at) = $3::timestamptz and send_status is null`, [
      planId,
      loaded.conn.account_id,
      loaded.plan.decided_at,
    ]),
  );
  return "ok";
}

export type SendOutcome = "sent" | "not-ready" | "not-connected" | "expired" | "daily-cap" | "refused" | "stopped" | "unconfirmed";

/**
 * Creates the approved, checked plan in the Meta ad account: a campaign, an ad set, the image,
 * then a creative and an ad for each variation. Everything is created PAUSED.
 *
 * Meta takes these one request at a time, so this can stop part-way. Each finished step is
 * saved, and each create request carries an idempotency key, so calling this again continues
 * from where it stopped and never creates anything twice:
 * - a clear refusal with nothing created puts the plan back ("refused");
 * - a clear refusal after something was created leaves it "stopped", to continue or give up;
 * - no clear answer leaves it "unconfirmed": continuing repeats that one request with the same
 *   key, which Meta answers with the object it already made, if it made one.
 * The plan is claimed first ("sending"), so two presses cannot run at once.
 */
export async function sendMetaPlan(ctx: MetaSendCtx, who: { orgId: string; email: string }, planId: string, now = new Date()): Promise<SendOutcome> {
  const claim = await ctx.db.withOrg(who.orgId, async (tx) => {
    const conn = await findAccount(tx, ctx);
    if (typeof conn === "string") return conn;
    const [{ n }] = await tx.query<{ n: number }>(`select count(*)::int as n from ad_plans where id <> $2 and send_status is not null and send_started_at > $1::timestamptz - interval '24 hours'`, [now, planId]);
    const [plan] = await tx.query<PlanRow>(
      `update ad_plans
          set send_status = 'sending', sent_via = $4, sent_by = $2, send_started_at = coalesce(send_started_at, $3), send_error = null,
              remote_customer = $5, remote_account_name = $6,
              send_progress = coalesce(send_progress, $7::text::jsonb), updated_at = now()
        where id = $1 and network = 'meta' and status = 'completed' and review = 'approved'
          and ((send_status is null and $8::boolean and checked_at >= decided_at and checked_customer = $5)
            or (send_status in ('stopped', 'unconfirmed') and remote_customer = $5 and send_started_at > $3::timestamptz - make_interval(days => $9::int)))
        returning ${PLAN_COLUMNS}`,
      // Marked as practice from the claim on, so however it ends it is never taken for a real campaign.
      [planId, who.email, now, ctx.practice ? "practice" : "api", conn.account_id, conn.account_name, JSON.stringify({ attempt: randomUUID(), tries: {}, ads: {} }), n < ctx.dailySends, CONTINUE_DAYS],
    );
    if (!plan) {
      const [fresh] = await tx.query<{ id: string }>(`select id from ad_plans where id = $1 and network = 'meta' and review = 'approved' and send_status is null and checked_at >= decided_at and checked_customer = $2`, [planId, conn.account_id]);
      return fresh && n >= ctx.dailySends ? ("daily-cap" as const) : ("not-ready" as const);
    }
    return { conn, plan, ads: await adsOf(tx, planId), image: await loadImage(tx, planId) };
  });
  if (typeof claim === "string") return claim;

  const { conn, plan, ads, image } = claim;
  const progress = plan.send_progress as Progress;
  const token = tokenOf(ctx, conn);
  const save = (extra = "", params: unknown[] = []) =>
    ctx.db.withOrg(who.orgId, (tx) => tx.query(`update ad_plans set send_progress = $2::text::jsonb, updated_at = now()${extra} where id = $1 and send_status = 'sending'`, [planId, JSON.stringify(progress), ...params]));
  let step = "campaign";
  /** One create request, with a key that stays the same until Meta clearly refuses it. */
  const create = async (name: string, kind: CreateKind, params: Params) => {
    step = name;
    return (await ctx.api.create(token, conn.account_id, kind, params, `${progress.attempt}-${name}-${progress.tries[name] ?? 0}`)).id;
  };

  try {
    if (!image || ads.length === 0) throw new AdsRefused("The plan has no image or no ad text left.");
    if (!progress.campaign) {
      progress.campaign = await create("campaign", "campaigns", campaignParams(plan));
      await save();
    }
    if (!progress.adset) {
      progress.adset = await create("adset", "adsets", adSetParams(plan, progress.campaign, conn.currency ?? ""));
      await save();
    }
    if (!progress.imageHash) {
      step = "image";
      progress.imageHash = (await ctx.api.uploadImage(token, conn.account_id, { bytes: image.bytes, name: `markie-${planId.slice(0, 8)}.${image.mime === "image/png" ? "png" : "jpg"}` })).hash;
      await save();
    }
    for (const ad of ads) {
      const made = (progress.ads[ad.id] ??= {});
      if (!made.creative) {
        made.creative = await create(`creative-${ad.position}`, "adcreatives", creativeParams(plan, ad, conn.page_id, progress.imageHash));
        await save();
      }
      if (!made.ad) {
        made.ad = await create(`ad-${ad.position}`, "ads", adParams(plan, ad, progress.adset, made.creative));
        await save();
      }
    }
  } catch (err) {
    if (err instanceof AdsRefused) {
      // A clear no: that request created nothing. The next try of this step uses a new key,
      // because Meta rejects a used key that arrives with different fields.
      progress.tries[step] = (progress.tries[step] ?? 0) + 1;
      const nothingMade = !progress.campaign;
      await ctx.db.withOrg(who.orgId, async (tx) => {
        await tx.query(
          nothingMade
            ? `update ad_plans set send_status = null, sent_via = null, sent_by = null, send_started_at = null, remote_customer = null, remote_account_name = null,
                 send_progress = null, checked_at = null, checked_customer = null, send_error = $2, updated_at = now() where id = $1 and send_status = 'sending'`
            : `update ad_plans set send_status = 'stopped', send_progress = $3::text::jsonb, send_error = $2, updated_at = now() where id = $1 and send_status = 'sending'`,
          nothingMade ? [planId, err.message.slice(0, 400)] : [planId, err.message.slice(0, 400), JSON.stringify(progress)],
        );
        if (err.signInNeeded) await tx.query(`update meta_ads_connections set invalid = true`);
      });
      return err.signInNeeded ? "expired" : nothingMade ? "refused" : "stopped";
    }
    await save(`, send_status = 'unconfirmed', send_error = $3`, [String((err as Error)?.message ?? "Meta did not answer.").slice(0, 400)]);
    return "unconfirmed";
  }

  // A practice send is nowhere in Meta: no campaign to point at.
  await save(`, send_status = 'sent', sent_at = now(), remote_campaign = $3`, [ctx.practice ? null : progress.campaign]);
  return "sent";
}

/**
 * A person ends a send that stopped part-way or got no clear answer. "sent": they found the
 * finished campaign in Ads Manager. "not-sent": give up on it, so the plan can be edited, checked
 * and sent afresh. Markie deletes nothing in Meta: what was created stays there, paused.
 */
export async function settleMetaSend(tx: Tx, planId: string, outcome: "sent" | "not-sent"): Promise<"ok" | "not-found"> {
  const rows = await tx.query<{ id: string }>(
    outcome === "sent"
      ? `update ad_plans set send_status = 'sent', sent_at = now(), send_error = null, remote_campaign = send_progress->>'campaign', updated_at = now()
          where id = $1 and network = 'meta' and send_status = 'unconfirmed' returning id`
      : `update ad_plans set send_status = null, sent_via = null, sent_by = null, send_started_at = null, remote_customer = null, remote_account_name = null,
           send_progress = null, checked_at = null, checked_customer = null, send_error = null, updated_at = now()
          where id = $1 and network = 'meta' and send_status in ('stopped', 'unconfirmed') returning id`,
    [planId],
  );
  return rows.length ? "ok" : "not-found";
}
