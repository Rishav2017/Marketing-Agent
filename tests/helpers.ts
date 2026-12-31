import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { platformScope, scope, type Db, type Tx } from "@/src/db/client";
import type { Deps } from "@/src/deps";
import { createStubCrawler } from "@/src/tools/crawler";
import { createFakeModel, type FakeModelOptions } from "@/src/model-fake";
import { createStubCms } from "@/src/tools/cms";
import { createStubResearchTools } from "@/src/tools/research-tools";
import { createStubSeoData } from "@/src/tools/seo-data";
import { createStubThreadResearch } from "@/src/tools/thread-research";
import { createStubThreadSearch } from "@/src/tools/thread-search";

export const ORG = "00000000-0000-0000-0000-000000000001";
export const OTHER_ORG = "00000000-0000-0000-0000-000000000002";

const MIGRATION = readdirSync(path.join(process.cwd(), "supabase/migrations"))
  .sort()
  .map((f) => readFileSync(path.join(process.cwd(), "supabase/migrations", f), "utf8"))
  .join("\n");

/** Real Postgres (in-process) with the real migration, so RLS and constraints are exercised. */
export async function createTestDb(): Promise<{ db: Db; pg: PGlite }> {
  const pg = new PGlite();
  await pg.exec(MIGRATION);
  await pg.exec(`insert into orgs (id, name) values ('${OTHER_ORG}', 'Other org')`);
  const db: Db = {
    withOrg: (orgId, fn) =>
      pg.transaction(async (t) => {
        const tx: Tx = {
          query: async (text, params = []) => (await t.query(text, params as never[])).rows as never,
        };
        await scope(tx, orgId);
        return fn(tx);
      }),
    asPlatform: (fn) =>
      pg.transaction(async (t) => {
        const tx: Tx = {
          query: async (text, params = []) => (await t.query(text, params as never[])).rows as never,
        };
        await platformScope(tx);
        return fn(tx);
      }),
  };
  return { db, pg };
}

export async function createRun(db: Db, orgId = ORG, keyword = "content brief") {
  const [row] = await db.withOrg(orgId, (tx) =>
    tx.query<{ id: string }>(
      `insert into runs (org_id, topic, keyword) values ($1, $2, $3) returning id`,
      [orgId, "How to write a content brief", keyword],
    ),
  );
  return row.id;
}

export const PRICES = { inputPerMTok: 3, outputPerMTok: 15 };
export const LIMITS = { maxModelSteps: 20, maxCostUsd: 2, researchMaxSteps: 8 };

export async function createTestDeps(opts: { fake?: FakeModelOptions; limits?: Partial<Deps["limits"]> } = {}) {
  const { db, pg } = await createTestDb();
  const cms = createStubCms();
  const model = createFakeModel(opts.fake);
  const threadSearch = createStubThreadSearch();
  const threadResearch = createStubThreadResearch();
  const seoData = createStubSeoData();
  const deps: Deps = {
    db,
    model,
    researchTools: createStubResearchTools(),
    cms,
    crawler: createStubCrawler(),
    threadSearch,
    threadResearch,
    seoData,
    seoDailyLookups: 20,
    seoMaxKeywords: 25,
    linkedinDailyDrafts: 15,
    facebookDailyDrafts: 15,
    xDailyDrafts: 15,
    adsDailyPlans: 5,
    researchDailySearches: 60,
    brainWeeklyCostUsd: 20,
    limits: { ...LIMITS, ...opts.limits },
    prices: PRICES,
  };
  return { deps, db, pg, cms, model, threadSearch, threadResearch, seoData };
}
