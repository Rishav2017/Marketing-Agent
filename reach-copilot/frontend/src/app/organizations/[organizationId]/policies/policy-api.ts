import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";

const POLL_MS = 3000;
export const PAGE_SIZE = 25;
export const VERSIONS_PAGE_SIZE = 10;

/** The limits in src/reach_copilot/policies. */
export const MAX_RULES_LENGTH = 40_000;
export const MAX_TEXT_LENGTH = 500;

/** The names in policies/policy.py, in the order the page shows them. */
export const TOPICS = [
  "outcome",
  "mention_conditions",
  "self_promotion_limits",
  "promotional_thread",
  "ai_content",
  "disclosure",
  "disclosure_details",
  "links",
  "link_conditions",
  "min_account_age_days",
  "min_karma",
  "strictness",
] as const;
export type Topic = (typeof TOPICS)[number];

const outcome = z.enum(["mention_allowed", "help_only", "promotional_thread_required", "skip"]);
const permission = z.enum(["allowed", "banned", "unclear"]);
const proposalStatus = z.enum(["pending", "ready", "failed"]);
const quotes = z.array(z.string());

function conclusion<Value extends z.ZodType>(value: Value) {
  return z.object({ value, quotes });
}

const statement = z.object({ text: z.string(), quote: z.string() });
const minimum = z.object({
  status: z.enum(["stated", "not_stated", "unclear"]),
  value: z.number().nullable(),
  quotes,
});

const policySchema = z.object({
  strictness: conclusion(z.enum(["low", "moderate", "high", "very_high"])),
  outcome: conclusion(outcome),
  mention_conditions: z.array(statement),
  self_promotion_limits: z.array(statement),
  promotional_thread: statement.nullable(),
  ai_content: conclusion(permission),
  disclosure: conclusion(z.enum(["required", "not_stated", "forbidden", "unclear"])),
  disclosure_details: z.array(statement),
  links: conclusion(permission),
  link_conditions: z.array(statement),
  min_account_age_days: minimum,
  min_karma: minimum,
});

const notesSchema = z.partialRecord(z.enum(TOPICS), z.string());

const summarySchema = z.object({
  subreddit: z.string(),
  listed: z.boolean(),
  state: z.enum(["none", "proposed", "confirmed", "recheck_due"]),
  version: z.number(),
  last_reviewed_at: z.string().nullable(),
  recheck_due_at: z.string().nullable(),
  outcome: outcome.nullable(),
  ai_content: permission.nullable(),
  open_proposal: z
    .object({ id: z.string(), status: proposalStatus, created_at: z.string() })
    .nullable(),
});

const versionSummarySchema = z.object({
  version: z.number(),
  outcome,
  confirmed_by: z.string().nullable(),
  last_reviewed_at: z.string(),
});

export const versionSchema = versionSummarySchema.extend({
  proposal_id: z.string(),
  policy: policySchema,
  notes: notesSchema,
  rules_text: z.string(),
});

const termsSchema = z.object({
  mode: z.enum(["not_confirmed", "skip", "human_written_only", "draft"]),
  may_mention_product: z.boolean(),
  links_allowed: z.boolean(),
  always_disclose: z.boolean(),
  mention_needs_promotional_thread: z.boolean(),
  promotional_thread: z.string().nullable(),
  reason: z.string(),
});

const subredditSchema = summarySchema.extend({
  current: versionSchema.nullable(),
  terms: termsSchema,
});

export const proposalSchema = z.object({
  id: z.string(),
  subreddit: z.string(),
  status: proposalStatus,
  created_at: z.string(),
  proposed_by: z.string().nullable(),
  rules_text: z.string(),
  recommendation: z
    .object({
      policy: policySchema,
      reasons: z.array(
        z.object({ topic: z.enum(TOPICS), message: z.string(), needs_review: z.boolean() }),
      ),
    })
    .nullable(),
  message: z.string().nullable(),
});

function pageOf<Item extends z.ZodType>(item: Item) {
  return z.object({ items: z.array(item), total: z.number() });
}

export type Policy = z.infer<typeof policySchema>;
export type Notes = z.infer<typeof notesSchema>;
export type Statement = z.infer<typeof statement>;
export type Minimum = z.infer<typeof minimum>;
export type SubredditSummary = z.infer<typeof summarySchema>;
export type SubredditView = z.infer<typeof subredditSchema>;
export type Terms = z.infer<typeof termsSchema>;
export type Version = z.infer<typeof versionSchema>;
export type Proposal = z.infer<typeof proposalSchema>;
export type Reason = NonNullable<Proposal["recommendation"]>["reasons"][number];

/** The cache key and API path of everything about policies, or about one subreddit. */
export function usePolicyAddress(subreddit?: string) {
  const { id, apiPath } = useOrganization();
  const root = ["organizations", id, "policies"] as const;
  return subreddit === undefined
    ? { queryKey: root, path: apiPath("/policies") as `/${string}` }
    : {
        queryKey: [...root, "subreddit", subreddit] as const,
        path: apiPath(`/policies/${encodeURIComponent(subreddit)}`) as `/${string}`,
      };
}

export function useSubreddits(search: string, page: number) {
  const { queryKey, path } = usePolicyAddress();
  return useQuery({
    queryKey: [...queryKey, "list", search, page],
    queryFn: ({ signal }) =>
      api.get(path, pageOf(summarySchema), {
        signal,
        query: { search: search || null, page, page_size: PAGE_SIZE },
      }),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) =>
      state.data?.items.some((item) => item.open_proposal?.status === "pending") ? POLL_MS : false,
  });
}

export function useSubreddit(subreddit: string) {
  const { queryKey, path } = usePolicyAddress(subreddit);
  return useQuery({
    queryKey: [...queryKey, "now"],
    queryFn: ({ signal }) => api.get(path, subredditSchema, { signal }),
  });
}

/** Asks again until the AI has finished reading. */
export function useProposal(subreddit: string, proposalId: string | null) {
  const { queryKey, path } = usePolicyAddress(subreddit);
  return useQuery({
    queryKey: [...queryKey, "proposal", proposalId],
    queryFn: ({ signal }) => api.get(`${path}/proposals/${proposalId}`, proposalSchema, { signal }),
    enabled: proposalId !== null,
    refetchInterval: ({ state }) => (state.data?.status === "pending" ? POLL_MS : false),
  });
}

export function useVersions(subreddit: string, page: number) {
  const { queryKey, path } = usePolicyAddress(subreddit);
  return useQuery({
    queryKey: [...queryKey, "versions", page],
    queryFn: ({ signal }) =>
      api.get(`${path}/versions`, pageOf(versionSummarySchema), {
        signal,
        query: { page, page_size: VERSIONS_PAGE_SIZE },
      }),
    placeholderData: keepPreviousData,
  });
}

/** A confirmed version never changes. */
export function useVersion(subreddit: string, version: number, enabled: boolean) {
  const { queryKey, path } = usePolicyAddress(subreddit);
  return useQuery({
    queryKey: [...queryKey, "version", version],
    queryFn: ({ signal }) => api.get(`${path}/versions/${version}`, versionSchema, { signal }),
    staleTime: Infinity,
    enabled,
  });
}
