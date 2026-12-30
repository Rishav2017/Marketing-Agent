import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { jobRunSchema } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";

const scanState = z.object({
  /** False while nothing is set up that could do this scan's searches. */
  can_search: z.boolean(),
  last_scan_at: z.string().nullable(),
  running: jobRunSchema.nullable(),
  /** The newest scan that is over, also if it failed. */
  last_run: jobRunSchema.nullable(),
});

export const discoverySchema = z.object({
  paused: z.boolean(),
  /** How many searches each scan runs now. */
  searches: z.number(),
  /** Besides those, fresh scans run each of these once a week. */
  subreddit_searches: z.array(z.object({ subreddit: z.string(), query: z.string() })),
  ranking: scanState,
  fresh: scanState,
  budget: z.object({
    monthly: z.number(),
    /** Null if they cannot be counted at the moment. */
    left: z.number().nullable(),
    kept_for_ranking: z.number(),
    resets_at: z.string(),
  }),
});

export type Discovery = z.infer<typeof discoverySchema>;
export type ScanKind = "ranking" | "fresh";

export function useDiscoveryKey() {
  const { id } = useOrganization();
  return ["organizations", id, "discovery"];
}

export function useDiscovery() {
  const { apiPath, can } = useOrganization();
  return useQuery({
    queryKey: useDiscoveryKey(),
    queryFn: ({ signal }) => api.get(apiPath("/discovery"), discoverySchema, { signal }),
    enabled: can("view_work"),
  });
}
