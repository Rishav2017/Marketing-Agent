import type { LanguageModel } from "ai";
import type { Limits, Prices } from "./budget";
import { createDataForSeoCrawler, createStubCrawler, type Crawler } from "./tools/crawler";
import { createPostgresDb, type Db } from "./db/client";
import { env } from "./env";
import { createModel } from "./model";
import { createStubCms, type Cms } from "./tools/cms";
import { createDataForSeoResearchTools } from "./tools/dataforseo";
import { createStubResearchTools, type ResearchTools } from "./tools/research-tools";
import { createDataForSeoThreadSearch, createStubThreadSearch, type ThreadSearch } from "./tools/thread-search";

export type Deps = {
  db: Db;
  model: LanguageModel;
  researchTools: ResearchTools;
  cms: Cms;
  crawler: Crawler;
  /** Google search for Reddit threads. Read-only. */
  threadSearch: ThreadSearch;
  limits: Limits;
  prices: Prices;
};

const g = globalThis as { __markieTestDeps?: Deps; __markieDb?: Db };
let built: Deps | undefined;

/**
 * Concrete wiring for this app. Tests replace it with setDeps().
 *
 * Built once per load of this module, so in development a code change is
 * picked up on the next request. Only the database pool is kept across
 * reloads, to avoid opening a new set of connections each time.
 */
export function getDeps(): Deps {
  if (g.__markieTestDeps) return g.__markieTestDeps;
  if (!built) {
    const e = env();
    const dataForSeo = {
      login: e.DATAFORSEO_LOGIN!,
      password: e.DATAFORSEO_PASSWORD!,
      baseUrl: e.DATAFORSEO_BASE_URL,
    };
    const real = e.MARKIE_RESEARCH_PROVIDER === "dataforseo";
    built = {
      db: (g.__markieDb ??= createPostgresDb(e.DATABASE_URL)),
      model: createModel(e),
      researchTools: real
        ? createDataForSeoResearchTools({
            ...dataForSeo,
            locationCode: e.MARKIE_SEO_LOCATION_CODE,
            languageCode: e.MARKIE_SEO_LANGUAGE_CODE,
          })
        : createStubResearchTools(),
      crawler: real ? createDataForSeoCrawler(dataForSeo) : createStubCrawler(),
      threadSearch: real
        ? createDataForSeoThreadSearch({
            ...dataForSeo,
            locationCode: e.MARKIE_SEO_LOCATION_CODE,
            languageCode: e.MARKIE_SEO_LANGUAGE_CODE,
          })
        : createStubThreadSearch(),
      cms: createStubCms(e.MARKIE_STUB_CMS_DIR),
      limits: {
        maxModelSteps: e.MARKIE_MAX_MODEL_STEPS,
        maxCostUsd: e.MARKIE_MAX_COST_USD,
        researchMaxSteps: e.MARKIE_RESEARCH_MAX_STEPS,
      },
      prices: {
        inputPerMTok: e.MARKIE_PRICE_INPUT_PER_MTOK,
        outputPerMTok: e.MARKIE_PRICE_OUTPUT_PER_MTOK,
      },
    };
  }
  return built;
}

export function setDeps(deps: Deps | undefined) {
  g.__markieTestDeps = deps;
}
