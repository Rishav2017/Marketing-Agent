import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { entrySchema } from "./settings/activity/describe-entry";

// Follows src/reach_copilot/overview. Kinds and steps are plain texts, so that a newer backend
// does not break this page.

const itemSchema = z.object({
  id: z.string().nullable(),
  name: z.string().nullable(),
  community: z.string().nullable(),
  detail: z.string().nullable(),
});

const groupSchema = z.object({ kind: z.string(), total: z.number(), items: z.array(itemSchema) });

const setupSchema = z.object({
  finished: z.boolean(),
  /** Only those that this person can do. */
  steps: z.array(z.object({ step: z.string(), done: z.boolean(), optional: z.boolean() })),
});

const opportunitySchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  community: z.string().nullable(),
  posted_at: z.string().nullable(),
  first_seen_at: z.string(),
  google_position: z.number().nullable(),
  score_total: z.number(),
  intent_type: z.string(),
  reason: z.string().nullable(),
});

const notificationSchema = z.object({
  id: z.string(),
  kind: z.string(),
  payload: z.record(z.string(), z.unknown()),
  created_at: z.string(),
});

const overviewSchema = z.object({
  setup: setupSchema.nullable(),
  attention: z.array(groupSchema),
  pending_approvals: z.number().nullable(),
  has_threads: z.boolean().nullable(),
  opportunities: z.object({ items: z.array(opportunitySchema), total: z.number() }).nullable(),
  /** Null for people who may not read the audit log. They get `notifications`. */
  activity: z.array(entrySchema).nullable(),
  notifications: z.array(notificationSchema).nullable(),
  /** Parts that could not be read. The others are still right. */
  failed: z.array(z.string()),
});

export type AttentionGroup = z.infer<typeof groupSchema>;
export type AttentionItem = z.infer<typeof itemSchema>;
export type Setup = z.infer<typeof setupSchema>;
export type Opportunity = z.infer<typeof opportunitySchema>;
export type Overview = z.infer<typeof overviewSchema>;

export function useOverview() {
  const { id, apiPath } = useOrganization();
  return useQuery({
    queryKey: ["organizations", id, "overview"],
    queryFn: ({ signal }) => api.get(apiPath("/overview"), overviewSchema, { signal }),
    staleTime: 0, // People come back here after doing what it told them.
  });
}
export type OverviewQuery = ReturnType<typeof useOverview>;
