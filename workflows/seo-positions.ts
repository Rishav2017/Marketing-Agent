import { getDeps } from "@/src/deps";
import { beginCheck, checkKeyword, finishCheck, markCheckFailed } from "@/src/seo/positions";

// A few at a time: each search takes several seconds at the provider.
const KEYWORDS_AT_ONCE = 4;

/** Look up every tracked keyword on Google and record where the organisation's domain stands. No model is used. */
export async function seoPositionsWorkflow(orgId: string, checkId: string) {
  "use workflow";
  try {
    const keywords = await beginStep(orgId, checkId);
    for (let i = 0; i < keywords.length; i += KEYWORDS_AT_ONCE) {
      await Promise.all(keywords.slice(i, i + KEYWORDS_AT_ONCE).map((id) => keywordStep(orgId, checkId, id)));
    }
    return await finishStep(orgId, checkId);
  } catch (err) {
    await failStep(orgId, checkId, String((err as Error)?.message ?? err).slice(0, 300));
    throw err;
  }
}

const ctx = (orgId: string, checkId: string) => {
  const { db, seoData } = getDeps();
  return { db, seoData, orgId, checkId };
};

async function beginStep(orgId: string, checkId: string) {
  "use step";
  return beginCheck(ctx(orgId, checkId));
}

async function keywordStep(orgId: string, checkId: string, keywordId: string) {
  "use step";
  await checkKeyword(ctx(orgId, checkId), keywordId);
}

async function finishStep(orgId: string, checkId: string) {
  "use step";
  return finishCheck(ctx(orgId, checkId));
}

async function failStep(orgId: string, checkId: string, error: string) {
  "use step";
  await markCheckFailed({ db: getDeps().db, orgId, checkId }, error);
}
