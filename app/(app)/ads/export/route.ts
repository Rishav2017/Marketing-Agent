import { planToCsv } from "@/src/ads/export";
import { loadPlanWithGroups } from "@/src/ads/run";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The approved plan as a file for Google Ads Editor. Only the signed-in organisation's own plan, and only once approved. */
export async function GET(request: Request) {
  const { orgId } = await requireSession();
  const id = new URL(request.url).searchParams.get("plan") ?? "";
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });
  const found = await getDeps().db.withOrg(orgId, (tx) => loadPlanWithGroups(tx, id));
  if (!found || found.plan.status !== "completed") return new Response("Not found", { status: 404 });
  if (found.plan.review !== "approved") return new Response("Approve the plan before downloading it.", { status: 409 });
  // The byte-order mark makes spreadsheet programs read the file as UTF-8.
  return new Response(`\uFEFF${planToCsv(found.plan, found.groups)}`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="markie-search-campaign-${id.slice(0, 8)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
