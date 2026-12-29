import { googleJson } from "./api";

export type GaProperty = { propertyId: string; displayName: string; account: string };

export type GaReportRequest = {
  startDate: string; // YYYY-MM-DD, or "28daysAgo"
  endDate: string;
  dimensions: string[];
  metrics: string[];
  limit?: number;
  /** Only sessions from organic search. */
  organicOnly?: boolean;
};

export type GaRow = { dimensions: string[]; metrics: number[] };

/** Analytics (GA4) properties the connected account can read. */
export async function listGaProperties(accessToken: string, doFetch?: typeof fetch): Promise<GaProperty[]> {
  const out: GaProperty[] = [];
  let pageToken = "";
  do {
    const res = await googleJson<{
      accountSummaries?: { displayName?: string; propertySummaries?: { property: string; displayName?: string }[] }[];
      nextPageToken?: string;
    }>(
      accessToken,
      `https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`,
      undefined,
      doFetch,
    );
    for (const account of res.accountSummaries ?? []) {
      for (const p of account.propertySummaries ?? []) {
        out.push({
          propertyId: p.property.replace(/^properties\//, ""),
          displayName: p.displayName ?? p.property,
          account: account.displayName ?? "",
        });
      }
    }
    pageToken = res.nextPageToken ?? "";
  } while (pageToken);
  return out;
}

/** One GA4 report. Rows come back as plain arrays in the order requested. */
export async function runGaReport(accessToken: string, propertyId: string, req: GaReportRequest, doFetch?: typeof fetch): Promise<GaRow[]> {
  if (!/^\d+$/.test(propertyId)) throw new Error("Invalid Analytics property id");
  const res = await googleJson<{
    rows?: { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] }[];
  }>(
    accessToken,
    `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`,
    {
      dateRanges: [{ startDate: req.startDate, endDate: req.endDate }],
      dimensions: req.dimensions.map((name) => ({ name })),
      metrics: req.metrics.map((name) => ({ name })),
      limit: req.limit ?? 1000,
      ...(req.organicOnly
        ? { dimensionFilter: { filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { value: "Organic Search" } } } }
        : {}),
    },
    doFetch,
  );
  return (res.rows ?? []).map((r) => ({
    dimensions: (r.dimensionValues ?? []).map((d) => d.value),
    metrics: (r.metricValues ?? []).map((m) => Number(m.value)),
  }));
}
