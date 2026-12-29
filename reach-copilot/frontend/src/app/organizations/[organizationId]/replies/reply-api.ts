import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { z } from "zod";
import { api, ApiError } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";

export const PAGE_SIZE = 25;
export const VERSIONS_PAGE_SIZE = 10;
export const QUEUE_PAGE_SIZE = 5;

/** The limits in replies/checks, replies/router.py and threads/text_intake.py. */
export const MAX_REPLY = 10_000;
export const MAX_EXPERIENCE = 1_500;
export const MAX_POST = 40_000;
export const MAX_COMMENTS = 50_000;

/** The states of replies/workflow.py, in order. */
export const STATES = [
  "discovered",
  "analyzed",
  "drafted",
  "verified",
  "pending_approval",
  "approved",
  "published",
  "tracked",
] as const;
export type ReplyState = (typeof STATES)[number];

const summarySchema = z.object({
  thread_id: z.string(),
  title: z.string().nullable(),
  url: z.string(),
  community: z.string().nullable(),
  state: z.enum(STATES),
  drafts: z.number(),
  last_worked_on_at: z.string(),
});

const threadSchema = z.object({
  id: z.string(),
  url: z.string(),
  community: z.string().nullable(),
  title: z.string().nullable(),
  snippet: z.string().nullable(),
  posted_at: z.string().nullable(),
  status: z.enum(["new", "saved", "dismissed"]),
  google_position: z.number().nullable(),
  google_position_checked_at: z.string().nullable(),
  score: z
    .object({
      total: z.number(),
      is_opportunity: z.boolean(),
      intent_type: z.string(),
      reason: z.string().nullable(),
      based_on: z.string(),
    })
    .nullable(),
});

export const textSchema = z.object({
  post: z.string(),
  comments: z.string().nullable(),
  added_at: z.string(),
  delete_at: z.string(),
});

const outcome = z.enum(["pass", "needs_revision", "not_checked", "blocked"]);
const checkResult = z.object({
  check: z.string(),
  status: z.enum(["pass", "needs_revision", "blocked"]),
  code: z.string(),
  message: z.string(),
});
const replyCheck = z.object({ word_count: z.number(), results: z.array(checkResult) });
const failedCheck = z.object({
  check: z.string(),
  outcome,
  reason: z.string(),
  sentences: z.array(z.string()),
});

const revisionSchema = z.object({
  id: z.string(),
  number: z.number(),
  change: z.enum([
    "drafted",
    "regenerated",
    "shortened",
    "expanded",
    "tone_changed",
    "written",
    "edited",
    "experience_added",
  ]),
  text: z.string().nullable(),
  sources: z.array(z.object({ sentence: z.string(), passages: z.array(z.string()) })),
  problems: z.array(z.object({ message: z.string() })),
  created_by_email: z.string().nullable(),
  model: z.string().nullable(),
  created_at: z.string(),
});

const newestSchema = revisionSchema.extend({
  check: replyCheck.nullable(),
  verification: z
    .object({
      result: z.object({ outcome, failed_checks: z.array(failedCheck) }),
      is_current: z.boolean(),
      checked_at: z.string(),
    })
    .nullable(),
});

const draftSchema = z.object({
  id: z.string(),
  kind: z.enum(["answer", "comparison", "own"]),
  revision: newestSchema,
  run_id: z.string().nullable(),
});

const posterSchema = z.object({
  id: z.string(),
  name: z.string(),
  reddit_username: z.string(),
  disclosure: z.string(),
});

export const replySchema = z.object({
  missing: z.array(
    z.object({
      code: z.enum([
        "thread_text",
        "community",
        "policy",
        "skip",
        "human_written_only",
        "poster",
      ]),
      message: z.string(),
      stops_research: z.boolean(),
      stops_writing: z.boolean(),
    }),
  ),
  policy: z.object({
    mode: z.enum(["not_confirmed", "skip", "human_written_only", "draft"]),
    reason: z.string(),
    last_reviewed_at: z.string().nullable(),
    may_mention_product: z.boolean(),
    links_allowed: z.boolean(),
    always_disclose: z.boolean(),
    promotional_thread: z.string().nullable(),
    conditions: z.array(z.string()),
  }),
  limits: z.object({ min_words: z.number(), max_words: z.number() }),
  in_promotional_thread: z.boolean(),
  poster: posterSchema.nullable(),
  posters: z.array(posterSchema),
  product_mention: z.object({ allowed: z.boolean(), reason: z.string() }),
  findings: z
    .object({
      question: z.string(),
      question_quote: z.string().nullable(),
      pain_point: z.string().nullable(),
      pain_point_quote: z.string().nullable(),
      points_to_cover: z.array(z.string()),
      relevant_facts: z.array(z.object({ passage_id: z.string(), why: z.string() })),
      recommended_approach: z.string(),
    })
    .nullable(),
  passages: z.array(
    z.object({
      id: z.string(),
      source_name: z.string(),
      heading: z.string().nullable(),
      page: z.number().nullable(),
      text: z.string(),
      is_current: z.boolean(),
    }),
  ),
  drafts: z.array(draftSchema),
  run_id: z.string().nullable(),
});

const blockers = z.array(z.object({ code: z.string(), message: z.string() }));

const requestSchema = z.object({
  id: z.string(),
  draft_id: z.string(),
  revision_number: z.number(),
  status: z.enum(["pending", "approved", "published", "tracked", "sent_back", "ended"]),
  submitted_at: z.string(),
  submitted_by_email: z.string().nullable(),
  approved_at: z.string().nullable(),
  approved_by_email: z.string().nullable(),
  poster: z.object({ name: z.string(), reddit_username: z.string() }).nullable(),
  opened_at: z.string().nullable(),
  published_at: z.string().nullable(),
  comment: z.string().nullable(),
  end_reason: z.enum(["edited", "poster_changed", "thread_dismissed"]).nullable(),
  closed_at: z.string().nullable(),
  closed_by_email: z.string().nullable(),
});

export const workflowSchema = z.object({
  drafts: z.array(
    z.object({ draft_id: z.string(), state: z.enum(STATES), blocked_by: blockers }),
  ),
  /** The reply that is submitted, approved or published. No other can be submitted meanwhile. */
  current: requestSchema.extend({ blocked_by: blockers }).nullable(),
  last_closed: requestSchema.nullable(),
  daily_limit: z.object({ limit: z.number(), remaining: z.number() }).nullable(),
});

const warnings = z.array(z.object({ code: z.string(), message: z.string() }));

const publishingSchema = z.object({
  /** Whether the reply was approved for the person signed in. Only they can post it. */
  is_publisher: z.boolean(),
  warnings,
  published: z.object({ url: z.string() }).nullable(),
});

/** What the publisher needs to post the reply by hand. */
export const openedSchema = z.object({ text: z.string(), thread_url: z.string(), warnings });

const queueSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      thread_id: z.string(),
      thread_title: z.string().nullable(),
      community: z.string().nullable(),
      submitted_at: z.string(),
      submitted_by_email: z.string().nullable(),
    }),
  ),
  total: z.number(),
});

/** The answers to a saved text. The page reads the whole reply again, so little is needed. */
export const savedSchema = z.object({ draft_id: z.string(), revision: z.object({ number: z.number() }) });

export type ReplySummary = z.infer<typeof summarySchema>;
export type Thread = z.infer<typeof threadSchema>;
export type ThreadText = z.infer<typeof textSchema>;
export type Reply = z.infer<typeof replySchema>;
export type Draft = z.infer<typeof draftSchema>;
export type DraftKind = Draft["kind"];
export type Revision = z.infer<typeof revisionSchema>;
export type NewestRevision = z.infer<typeof newestSchema>;
export type Workflow = z.infer<typeof workflowSchema>;
export type OpenedReply = z.infer<typeof openedSchema>;
export type Passage = Reply["passages"][number];
export type MissingItem = Reply["missing"][number];
export type VerificationOutcome = z.infer<typeof outcome>;

export function useReplies(state: ReplyState | null, search: string, page: number) {
  const { id, apiPath } = useOrganization();
  return useQuery({
    queryKey: ["organizations", id, "replies", "list", state, search, page],
    queryFn: ({ signal }) =>
      api.get(apiPath("/replies"), z.object({ items: z.array(summarySchema), total: z.number() }), {
        signal,
        query: { state, search: search || null, page, page_size: PAGE_SIZE },
      }),
    placeholderData: keepPreviousData,
  });
}

/** Replies that wait for somebody to approve them, newest first. */
export function useApprovalQueue(page: number) {
  const { id, apiPath } = useOrganization();
  return useQuery({
    queryKey: ["organizations", id, "replies", "queue", page],
    queryFn: ({ signal }) =>
      api.get(apiPath("/reply-requests"), queueSchema, {
        signal,
        query: { status: "pending", page, page_size: QUEUE_PAGE_SIZE },
      }),
    placeholderData: keepPreviousData,
  });
}

/** The addresses of one thread and its reply, and what to read again after a change. */
export function useReplyAddress(threadId: string) {
  const { id, apiPath } = useOrganization();
  const queryClient = useQueryClient();
  const thread = apiPath(`/threads/${encodeURIComponent(threadId)}`) as `/${string}`;
  /** Resolves when the page shows what is saved now. */
  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["organizations", id, "replies"] }),
    [queryClient, id],
  );
  return {
    thread,
    reply: `${thread}/reply` as const,
    queryKey: ["organizations", id, "replies", "thread", threadId] as const,
    refresh,
  };
}

export function useThread(threadId: string) {
  const { thread, queryKey } = useReplyAddress(threadId);
  return useQuery({
    queryKey: [...queryKey, "facts"],
    queryFn: ({ signal }) => api.get(thread, threadSchema, { signal }),
  });
}

/** Null while nobody has added the thread's text. */
export function useThreadText(threadId: string) {
  const { thread, queryKey } = useReplyAddress(threadId);
  return useQuery({
    queryKey: [...queryKey, "text"],
    queryFn: async ({ signal }) => {
      try {
        return await api.get(`${thread}/text`, textSchema, { signal });
      } catch (error) {
        if (error instanceof ApiError && error.code === "no_thread_text") return null;
        throw error;
      }
    },
  });
}

export function useReply(threadId: string) {
  const { reply, queryKey } = useReplyAddress(threadId);
  return useQuery({
    queryKey: [...queryKey, "reply"],
    queryFn: ({ signal }) => api.get(reply, replySchema, { signal }),
    // Someone else may work on it too.
    refetchOnWindowFocus: "always",
  });
}

export function useWorkflow(threadId: string) {
  const { reply, queryKey } = useReplyAddress(threadId);
  return useQuery({
    queryKey: [...queryKey, "workflow"],
    queryFn: ({ signal }) => api.get(`${reply}/workflow`, workflowSchema, { signal }),
    refetchOnWindowFocus: "always",
  });
}

export function usePublishing(threadId: string, requestId: string) {
  const { reply, queryKey } = useReplyAddress(threadId);
  return useQuery({
    queryKey: [...queryKey, "publishing", requestId],
    queryFn: ({ signal }) =>
      api.get(`${reply}/requests/${requestId}/publishing`, publishingSchema, { signal }),
  });
}

export function useRevisions(threadId: string, draftId: string, page: number, enabled: boolean) {
  const { reply, queryKey } = useReplyAddress(threadId);
  return useQuery({
    queryKey: [...queryKey, "revisions", draftId, page],
    queryFn: ({ signal }) =>
      api.get(
        `${reply}/drafts/${draftId}/revisions`,
        z.object({ items: z.array(revisionSchema), total: z.number() }),
        { signal, query: { page, page_size: VERSIONS_PAGE_SIZE } },
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
}
