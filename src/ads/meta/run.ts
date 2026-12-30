import type { LanguageModel } from "ai";
import { AD_PLAN_SUBJECT, type Limits, type Prices } from "../../budget";
import type { Db, Tx } from "../../db/client";
import { runNode } from "../../run-node";
import { loadSource } from "../../social/run";
import { cleanLine } from "../limits";
import { PLAN_COLUMNS, type PlanRow } from "../run";
import { knownText } from "../write";
import { acceptImage, type ImageProblem } from "./image";
import { DESCRIPTION_MAX, HEADLINE_MAX, isCta, PRIMARY_MAX } from "./limits";
import { buildMetaAds, checkMetaAd, writeMetaAds } from "./write";

type Ctx = { db: Db; model: LanguageModel; limits: Limits; prices: Prices; orgId: string; planId: string };

export type MetaAdRow = { id: string; plan_id: string; position: number; primary_text: string; headline: string; description: string; checks: string[]; edited: boolean };
const AD_COLUMNS = `id, plan_id, position, primary_text, headline, description, checks, edited`;
export type ImageMeta = { mime: string; width: number; height: number; size: number; created_at: Date };

const briefOf = (plan: { page_url: string; offer: string; conversion: string }) => ({ pageUrl: plan.page_url, offer: plan.offer, conversion: plan.conversion });
const toDraft = (tx: Tx, planId: string) => tx.query(`update ad_plans set review = 'draft', decided_by = null, decided_at = null, updated_at = now() where id = $1`, [planId]);

/** The one model call of a Meta plan: the ad's text, in a few variations, held to Meta's recommended lengths in code. */
export async function writeAdsStep(ctx: Ctx): Promise<"ok" | string> {
  const { db, orgId, planId } = ctx;
  const { plan, source } = await db.withOrg(orgId, async (tx) => {
    const [plan] = await tx.query<PlanRow>(`select ${PLAN_COLUMNS} from ad_plans where id = $1 and network = 'meta'`, [planId]);
    if (!plan) throw new Error(`Meta ad plan ${planId} not found`);
    const source = await loadSource(tx);
    if (!source) throw new Error("The product profile was removed while the plan was being made.");
    return { plan, source };
  });
  if (!isCta(plan.cta)) throw new Error("The plan has no button to write for.");
  const cta = plan.cta;
  const outcome = await runNode({ db, orgId, runId: planId, subject: AD_PLAN_SUBJECT, prices: ctx.prices, limits: ctx.limits }, { name: "meta-ads-write", runStatus: "writing" }, async () => {
    const brief = briefOf(plan);
    const { raw, usage } = await writeMetaAds(source, brief, cta, ctx);
    const ads = buildMetaAds(raw);
    if (ads.length === 0) throw new Error("The ads did not come back in a usable shape.");
    const known = knownText(source, brief);
    await db.withOrg(orgId, async (tx) => {
      await tx.query(`delete from meta_ads where plan_id = $1`, [planId]);
      for (const [i, ad] of ads.entries()) {
        await tx.query(`insert into meta_ads (org_id, plan_id, position, primary_text, headline, description, checks) values ($1, $2, $3, $4, $5, $6, $7::text::jsonb)`, [
          orgId,
          planId,
          i + 1,
          ad.primaryText,
          ad.headline,
          ad.description,
          JSON.stringify(checkMetaAd(ad, known)),
        ]);
      }
    });
    return { artifact: null, usage };
  });
  return outcome.halted ?? "ok";
}

export type EditOutcome = "ok" | "not-found" | "locked" | "primary-long" | "headline-long" | "description-long" | "empty";

/** A person's own text for one variation. Refused, not trimmed, when over Markie's ceilings. An edit takes the plan's approval back. */
export async function saveMetaAd(tx: Tx, adId: string, input: { primaryText: string; headline: string; description: string }): Promise<EditOutcome> {
  const primaryText = input.primaryText.replace(/\r\n/g, "\n").trim();
  const headline = cleanLine(input.headline);
  const description = cleanLine(input.description);
  if (!primaryText || !headline) return "empty";
  if ([...primaryText].length > PRIMARY_MAX) return "primary-long";
  if ([...headline].length > HEADLINE_MAX) return "headline-long";
  if ([...description].length > DESCRIPTION_MAX) return "description-long";
  const [found] = await tx.query<{ plan_id: string; page_url: string; offer: string; conversion: string; send_status: string | null }>(
    `select a.plan_id, p.page_url, p.offer, p.conversion, p.send_status from meta_ads a join ad_plans p on p.id = a.plan_id where a.id = $1 and p.status = 'completed'`,
    [adId],
  );
  if (!found) return "not-found";
  // Once a send has begun, the plan is what Meta is being given.
  if (found.send_status) return "locked";
  const source = await loadSource(tx);
  const checks = source ? checkMetaAd({ primaryText, headline, description }, knownText(source, briefOf(found))) : [];
  await tx.query(`update meta_ads set primary_text = $2, headline = $3, description = $4, checks = $5::text::jsonb, edited = true, updated_at = now() where id = $1`, [
    adId,
    primaryText,
    headline,
    description,
    JSON.stringify(checks),
  ]);
  await toDraft(tx, found.plan_id);
  return "ok";
}

/** Removes one variation. The last one stays. */
export async function removeMetaAd(tx: Tx, adId: string): Promise<"ok" | "not-found" | "last" | "locked"> {
  const [ad] = await tx.query<{ plan_id: string; n: number; send_status: string | null }>(
    `select a.plan_id, p.send_status, (select count(*) from meta_ads o where o.plan_id = a.plan_id)::int as n
       from meta_ads a join ad_plans p on p.id = a.plan_id where a.id = $1 and p.status = 'completed'`,
    [adId],
  );
  if (!ad) return "not-found";
  if (ad.send_status) return "locked";
  if (ad.n === 1) return "last";
  await tx.query(`delete from meta_ads where id = $1`, [adId]);
  await toDraft(tx, ad.plan_id);
  return "ok";
}

/**
 * Keeps the image a person uploaded for a plan, replacing any earlier one. Its type and size are
 * read from the bytes themselves. A new image takes the plan's approval back.
 */
export async function saveImage(tx: Tx, orgId: string, planId: string, bytes: Uint8Array, by: string): Promise<"ok" | "not-found" | "locked" | ImageProblem> {
  const info = acceptImage(bytes);
  if (typeof info === "string") return info;
  const [plan] = await tx.query<{ send_status: string | null }>(`select send_status from ad_plans where id = $1 and network = 'meta' and status = 'completed'`, [planId]);
  if (!plan) return "not-found";
  if (plan.send_status) return "locked";
  await tx.query(
    `insert into meta_ad_images (plan_id, org_id, mime, width, height, size, bytes, uploaded_by)
     values ($1, $2, $3, $4, $5, $6, decode($7, 'base64'), $8)
     on conflict (plan_id) do update set mime = excluded.mime, width = excluded.width, height = excluded.height, size = excluded.size,
       bytes = excluded.bytes, uploaded_by = excluded.uploaded_by, created_at = now()`,
    [planId, orgId, info.mime, info.width, info.height, bytes.length, Buffer.from(bytes).toString("base64"), by],
  );
  await toDraft(tx, planId);
  return "ok";
}

/** The stored image, for showing it back to the organisation that uploaded it. */
export async function loadImage(tx: Tx, planId: string): Promise<{ mime: string; bytes: Buffer } | null> {
  const [row] = await tx.query<{ mime: string; data: string }>(`select mime, encode(bytes, 'base64') as data from meta_ad_images where plan_id = $1`, [planId]);
  return row ? { mime: row.mime, bytes: Buffer.from(row.data, "base64") } : null;
}

/** A person's decision about a finished Meta plan. Approving needs at least one variation and an image. It runs nothing. */
export async function setMetaReview(tx: Tx, planId: string, review: "draft" | "approved", by: string): Promise<"ok" | "not-found" | "no-image" | "locked"> {
  const [plan] = await tx.query<{ ads: number; image: boolean; send_status: string | null }>(
    `select p.send_status, (select count(*) from meta_ads a where a.plan_id = p.id)::int as ads, exists (select 1 from meta_ad_images i where i.plan_id = p.id) as image
       from ad_plans p where p.id = $1 and p.network = 'meta' and p.status = 'completed'`,
    [planId],
  );
  if (!plan || plan.ads === 0) return "not-found";
  if (plan.send_status) return "locked";
  if (review === "approved" && !plan.image) return "no-image";
  await tx.query(`update ad_plans set review = $2, decided_by = $3, decided_at = now(), updated_at = now() where id = $1`, [planId, review, by]);
  return "ok";
}

/** `canContinue`: a send that stopped is still inside the time Meta remembers its requests (`days`). */
export async function loadMetaPlan(tx: Tx, planId: string, days = 6): Promise<{ plan: PlanRow; ads: MetaAdRow[]; image: ImageMeta | null; canContinue: boolean } | null> {
  const [plan] = await tx.query<PlanRow>(`select ${PLAN_COLUMNS} from ad_plans where id = $1 and network = 'meta'`, [planId]);
  if (!plan) return null;
  const ads = await tx.query<MetaAdRow>(`select ${AD_COLUMNS} from meta_ads where plan_id = $1 order by position`, [planId]);
  const [image] = await tx.query<ImageMeta>(`select mime, width, height, size, created_at from meta_ad_images where plan_id = $1`, [planId]);
  const [{ fresh }] = await tx.query<{ fresh: boolean }>(`select coalesce(send_started_at > now() - make_interval(days => $2::int), false) as fresh from ad_plans where id = $1`, [planId, days]);
  return { plan, ads, image: image ?? null, canContinue: fresh };
}
