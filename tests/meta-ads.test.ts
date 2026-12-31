import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { acceptImage, imageNote, readImage } from "@/src/ads/meta/image";
import { HEADLINE_RECOMMENDED, IMAGE, isCta, isMetaCountry, PRIMARY_RECOMMENDED } from "@/src/ads/meta/limits";
import { loadImage, loadMetaPlan, removeMetaAd, saveImage, saveMetaAd, setMetaReview, writeAdsStep } from "@/src/ads/meta/run";
import { buildMetaAds, checkMetaAd } from "@/src/ads/meta/write";
import { checkPlan } from "@/src/ads/google/send";
import { createStubGoogleAdsApi } from "@/src/tools/google-ads";
import { beginConnection } from "@/src/ads/google/connect";
import { finishPlan, loadPlanWithGroups, plansToday, setPlanReview } from "@/src/ads/run";
import { adsPlan } from "@/src/capabilities/ads-plan";
import { MetaAdsPlanInput, metaAdsPlan } from "@/src/capabilities/meta-ads-plan";
import { validateCapability } from "@/src/capability";
import type { Db } from "@/src/db/client";
import { saveProfile } from "@/src/reddit/profile";
import { createTestDeps, ORG, OTHER_ORG } from "./helpers";

const PROFILE = { productName: "Acme Builder", description: "Acme Builder turns a written idea into a working mobile app.", audience: "Founders", keywords: ["ai app builder"], competitors: [], subreddits: [] };
const KEY = Buffer.alloc(32, 7).toString("base64");

/** A real, tiny PNG file of the given size (one colour). */
function png(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]); // the checksum is not read
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), chunk("IEND", Buffer.alloc(0))]);
}
/** The start of a JPEG file: an application block, then the frame header that carries the size. */
const jpeg = (width: number, height: number) =>
  Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...Array(14).fill(0), 0xff, 0xc2, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, ...Array(12).fill(0)]);

async function ready(offer = "A tool that turns an idea into a mobile app", orgId = ORG) {
  const t = await createTestDeps();
  await t.db.withOrg(orgId, (tx) => saveProfile(tx, orgId, PROFILE));
  const [{ id: planId }] = await t.db.withOrg(orgId, (tx) =>
    tx.query<{ id: string }>(
      `insert into ad_plans (org_id, network, page_url, offer, conversion, daily_budget, country, cta, campaign_name)
       values ($1, 'meta', 'https://acme.test/builder', $2, 'start a trial', 20, 'GB', 'SIGN_UP', 'Markie - Meta - acme.test') returning id`,
      [orgId, offer],
    ),
  );
  const { db, model, limits, prices } = t.deps;
  const ctx = { db, model, limits, prices, orgId, planId };
  return { t, db: t.db, planId, ctx };
}
/** What the workflow does, without the workflow runtime. */
async function written(offer?: string) {
  const r = await ready(offer);
  expect(await writeAdsStep(r.ctx)).toBe("ok");
  await finishPlan(r.ctx, null);
  return { ...r, ...(await r.db.withOrg(ORG, (tx) => loadMetaPlan(tx, r.planId)))! };
}
const upload = (db: Db, planId: string, bytes: Uint8Array, orgId = ORG) => db.withOrg(orgId, (tx) => saveImage(tx, orgId, planId, bytes, "ada@example.com"));
const review = (db: Db, planId: string, to: "draft" | "approved", orgId = ORG) => db.withOrg(orgId, (tx) => setMetaReview(tx, planId, to, "ada@example.com"));

describe("the Meta ads capability", () => {
  it("conforms to the contract and accepts only what Markie supports", () => {
    expect(validateCapability(metaAdsPlan)).toEqual([]);
    expect(metaAdsPlan.requiredTools).toEqual(["model"]);
    expect(metaAdsPlan.entity).toBe(adsPlan.entity);
    const ok = { pageUrl: "acme.test/builder", offer: "A tool that builds apps", conversion: "start a trial", dailyBudget: "20" };
    expect(MetaAdsPlanInput.parse(ok)).toEqual({ ...ok, pageUrl: "https://acme.test/builder", dailyBudget: 20, country: "US", cta: "LEARN_MORE" });
    // No EU countries yet, and only Meta's own button types.
    expect(MetaAdsPlanInput.safeParse({ ...ok, country: "DE" }).success).toBe(false);
    expect(MetaAdsPlanInput.safeParse({ ...ok, cta: "CLICK_HERE" }).success).toBe(false);
    expect(MetaAdsPlanInput.safeParse({ ...ok, pageUrl: "http://acme.test" }).success).toBe(false);
    expect([isCta("SIGN_UP"), isCta("toString"), isMetaCountry("IN"), isMetaCountry("FR")]).toEqual([true, false, true, false]);
  });
});

describe("the ad text", () => {
  it("keeps only variations within Meta's recommended lengths, without repeats", async () => {
    const { ads, plan } = await written();
    // The test model also sent a repeat, a too-short text, a too-long headline and a fourth that fits.
    expect(ads.map((a) => a.headline)).toEqual(["Build Your App From an Idea", "From Prompt to Working App", "See It on Your Phone"]);
    for (const a of ads) {
      expect([...a.headline].length).toBeLessThanOrEqual(HEADLINE_RECOMMENDED);
      expect([...a.primary_text].length).toBeGreaterThanOrEqual(PRIMARY_RECOMMENDED.min);
      expect([...a.primary_text].length).toBeLessThanOrEqual(PRIMARY_RECOMMENDED.max);
    }
    // An over-long description is left out, not cut.
    expect(ads.map((a) => a.description)).toEqual(["No mobile team needed", "", ""]);
    expect(ads.every((a) => a.checks.length === 0)).toBe(true);
    expect(plan).toMatchObject({ status: "completed", review: "draft", network: "meta", cta: "SIGN_UP", country: "GB" });
  });

  it("fails the plan when nothing usable comes back, and writes the cost to the ledger", async () => {
    const r = await ready("BROKEN offer for a tool that builds apps");
    await expect(writeAdsStep(r.ctx)).rejects.toThrow(/usable shape/);
    const ok = await written();
    const runs = await ok.db.withOrg(ORG, (tx) => tx.query<{ node: string; status: string }>(`select node, status from node_runs where ad_plan_id = $1`, [ok.planId]));
    expect(runs).toEqual([{ node: "meta-ads-write", status: "ok" }]);
  });

  it("flags a figure or a claim the person never gave, and text Meta would cut", async () => {
    const { ads } = await written("STAT A tool that turns an idea into a mobile app");
    expect(ads.find((a) => a.headline === "From Prompt to Working App")!.checks.join(" ")).toMatch(/9,000/);
    const known = "acme builder turns an idea into an app";
    expect(checkMetaAd({ primaryText: "The best app builder, guaranteed.", headline: "Build Apps", description: "" }, known).join(" ")).toMatch(/best, guaranteed/);
    expect(checkMetaAd({ primaryText: "x ".repeat(90), headline: "A headline that is longer than Meta shows", description: "" }, known)).toHaveLength(2);
    expect(buildMetaAds({ ads: [{ primaryText: "  Build   an app from an idea, and see it running on your phone today.  ", headline: " Idea  to App ", description: "" }] })).toEqual([
      { primaryText: "Build an app from an idea, and see it running on your phone today.", headline: "Idea to App", description: "" },
    ]);
  });

  it("keeps a person's edit within Markie's ceilings and takes the approval back", async () => {
    const { db, planId, ads } = await written();
    await upload(db, planId, png(1440, 1800));
    expect(await review(db, planId, "approved")).toBe("ok");
    const edit = (input: { primaryText: string; headline: string; description: string }, id = ads[0].id, orgId = ORG) => db.withOrg(orgId, (tx) => saveMetaAd(tx, id, input));
    const good = { primaryText: "Line one.\r\nLine two, with 9,000 teams.", headline: "A Headline Somewhat Over the Recommended", description: "" };
    expect(await edit({ ...good, headline: "x".repeat(61) })).toBe("headline-long");
    expect(await edit({ ...good, primaryText: "y".repeat(501) })).toBe("primary-long");
    expect(await edit({ ...good, description: "z".repeat(61) })).toBe("description-long");
    expect(await edit({ ...good, headline: "  " })).toBe("empty");
    expect(await edit(good, ads[0].id, OTHER_ORG)).toBe("not-found");
    expect((await db.withOrg(ORG, (tx) => loadMetaPlan(tx, planId)))!.plan.review).toBe("approved");

    expect(await edit(good)).toBe("ok");
    const after = (await db.withOrg(ORG, (tx) => loadMetaPlan(tx, planId)))!;
    expect(after.plan.review).toBe("draft");
    expect(after.ads[0]).toMatchObject({ primary_text: "Line one.\nLine two, with 9,000 teams.", edited: true });
    // The person's own text is checked by the same rules.
    expect(after.ads[0].checks.join(" ")).toMatch(/9,000/);
    expect(after.ads[0].checks.join(" ")).toMatch(/over 27 characters/);
  });

  it("removes a variation but keeps the last one", async () => {
    const { db, ads } = await written();
    const remove = (id: string, orgId = ORG) => db.withOrg(orgId, (tx) => removeMetaAd(tx, id));
    expect(await remove(ads[0].id, OTHER_ORG)).toBe("not-found");
    expect(await remove(ads[0].id)).toBe("ok");
    expect(await remove(ads[1].id)).toBe("ok");
    expect(await remove(ads[2].id)).toBe("last");
  });
});

describe("the image", () => {
  it("is read from the file's own bytes, whatever it is called", () => {
    expect(readImage(png(1440, 1800))).toEqual({ mime: "image/png", width: 1440, height: 1800 });
    expect(readImage(jpeg(1200, 1500))).toEqual({ mime: "image/jpeg", width: 1200, height: 1500 });
    for (const not of [new Uint8Array(0), Buffer.from("<svg onload=alert(1)>"), Buffer.from("GIF89a" + "0".repeat(40)), Uint8Array.from([0xff, 0xd8, 0x00, 0x00, ...Array(20).fill(0)]), png(1440, 1800).subarray(0, 20)]) {
      expect(readImage(not)).toBeNull();
    }
    expect(acceptImage(png(599, 800))).toBe("too-small");
    expect(acceptImage(Buffer.from("not an image"))).toBe("not-image");
    expect(acceptImage(new Uint8Array(IMAGE.maxBytes + 1))).toBe("too-large");
    expect(acceptImage(png(600, 750))).toMatchObject({ width: 600 });
    // 4:5 within Meta's 3% tolerance needs no note; anything else gets one.
    expect([imageNote(1440, 1800), imageNote(1440, 1780)]).toEqual([null, null]);
    expect(imageNote(1200, 628)).toMatch(/1200 × 628.*4:5/);
  });

  it("is stored for the plan, replaced by a new one, and kept from other organisations", async () => {
    const { db, planId } = await written();
    const first = png(1440, 1800);
    expect(await upload(db, planId, Buffer.from("nope"))).toBe("not-image");
    expect(await upload(db, planId, first, OTHER_ORG)).toBe("not-found");
    expect(await upload(db, planId, first)).toBe("ok");
    const stored = (await db.withOrg(ORG, (tx) => loadImage(tx, planId)))!;
    expect(stored.mime).toBe("image/png");
    expect(Buffer.compare(stored.bytes, Buffer.from(first))).toBe(0);
    expect(await db.withOrg(OTHER_ORG, (tx) => loadImage(tx, planId))).toBeNull();

    expect(await upload(db, planId, jpeg(1200, 1500))).toBe("ok");
    expect((await db.withOrg(ORG, (tx) => loadMetaPlan(tx, planId)))!.image).toMatchObject({ mime: "image/jpeg", width: 1200, height: 1500 });
    expect(await db.withOrg(ORG, (tx) => tx.query(`select count(*)::int as n from meta_ad_images`))).toEqual([{ n: 1 }]);
  });

  it("is needed before a plan can be approved, and a new one takes the approval back", async () => {
    const { db, planId } = await written();
    expect(await review(db, planId, "approved")).toBe("no-image");
    await upload(db, planId, png(1440, 1800));
    expect(await review(db, planId, "approved", OTHER_ORG)).toBe("not-found");
    expect(await review(db, planId, "approved")).toBe("ok");
    expect((await db.withOrg(ORG, (tx) => loadMetaPlan(tx, planId)))!.plan).toMatchObject({ review: "approved", decided_by: "ada@example.com" });
    await upload(db, planId, png(1080, 1350));
    expect((await db.withOrg(ORG, (tx) => loadMetaPlan(tx, planId)))!.plan.review).toBe("draft");
  });
});

describe("Meta plans and Google plans", () => {
  it("stay apart: a Meta plan is never a Google plan, and cannot be sent to Google Ads", async () => {
    const { db, planId } = await written();
    await upload(db, planId, png(1440, 1800));
    await review(db, planId, "approved");
    // Not visible to the Google Search page, its review, or its file download.
    expect(await db.withOrg(ORG, (tx) => loadPlanWithGroups(tx, planId))).toBeNull();
    expect(await db.withOrg(ORG, (tx) => setPlanReview(tx, planId, "approved", "ada@example.com"))).toBe("not-found");
    // And nothing reaches Google Ads for it.
    await beginConnection(db, KEY, { orgId: ORG, userId: "00000000-0000-4000-8000-0000000000a1", refreshToken: "r", accounts: [{ id: "111", name: "Acme", currency: "USD", test: false, loginId: null }] });
    const api = createStubGoogleAdsApi();
    expect(await checkPlan({ db, api, encryptionKey: KEY, dailySends: 5 }, ORG, planId, { country: "US", maxCpc: null })).toBe("not-found");
    expect(api.calls).toHaveLength(0);
    // Both kinds count towards the one daily allowance.
    expect(await db.withOrg(ORG, plansToday)).toBe(1);
  });
});
