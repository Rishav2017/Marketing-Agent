import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { z } from "zod";
import { api, ApiError } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";

export const PAGE_SIZE = 25;

/** The limits in src/reach_copilot/threads/text_intake.py. */
export const MAX_POST_LENGTH = 40_000;
export const MAX_COMMENTS_LENGTH = 50_000;

const intentType = z.enum([
  "looking_to_buy",
  "asking_for_recommendations",
  "comparing_alternatives",
  "asking_how_to_solve_a_problem",
  "complaining_about_current_solution",
  "discussing_competitors",
  "general_discussion",
  "irrelevant",
]);
const intentLevel = z.enum(["high", "medium", "low"]);
const dimension = z.enum([
  "buyer_intent",
  "product_relevance",
  "problem_alignment",
  "search_visibility",
  "audience_fit",
  "recency",
]);
const status = z.enum(["new", "saved", "dismissed"]);

export type IntentType = z.infer<typeof intentType>;
export type IntentLevel = z.infer<typeof intentLevel>;
export type Dimension = z.infer<typeof dimension>;
export type ThreadStatus = z.infer<typeof status>;

const scoreSchema = z.object({
  total: z.number(),
  is_opportunity: z.boolean(),
  intent_type: intentType,
  intent_level: intentLevel,
  /** Null once the pasted text it was drawn from is deleted. */
  reason: z.string().nullable(),
  breakdown: z.array(
    z.object({
      dimension,
      known: z.boolean(),
      rating: z.number().nullable(),
      weight: z.number(),
      contribution: z.number(),
    }),
  ),
  based_on: z.enum(["snippet", "full_text"]),
  model: z.string(),
  assessed_at: z.string(),
});

export const threadSchema = z.object({
  id: z.string(),
  url: z.string(),
  community: z.string().nullable(),
  title: z.string().nullable(),
  snippet: z.string().nullable(),
  posted_at: z.string().nullable(),
  status,
  assignee: z.object({ user_id: z.string(), name: z.string() }).nullable(),
  feeds: z.array(z.enum(["ranking", "fresh", "added"])),
  google_position: z.number().nullable(),
  google_position_checked_at: z.string().nullable(),
  previous_google_position: z.number().nullable(),
  entered_top_ten_at: z.string().nullable(),
  entered_top_ten_query: z.string().nullable(),
  first_seen_at: z.string(),
  last_seen_at: z.string(),
  score: scoreSchema.nullable(),
});

/** A fresh search's place is left out on purpose: it is not a Google position. */
export const findingSchema = z.object({
  feed: z.enum(["ranking", "fresh"]),
  query: z.string(),
  first_seen_at: z.string(),
  last_checked_at: z.string(),
  position_history: z.array(z.object({ checked_at: z.string(), position: z.number().nullable() })),
});

const detailsSchema = threadSchema.extend({ found_by: z.array(findingSchema) });

const textSchema = z.object({
  post: z.string(),
  comments: z.string().nullable(),
  added_at: z.string(),
  delete_at: z.string(),
});

export const savedTextSchema = textSchema.extend({ job_run_id: z.string() });

const pageSchema = z.object({ items: z.array(threadSchema), total: z.number() });

const membersSchema = z.object({
  items: z.array(z.object({ user_id: z.string(), name: z.string(), roles: z.array(z.string()) })),
  total: z.number(),
});

export type Thread = z.infer<typeof threadSchema>;
export type ThreadDetails = z.infer<typeof detailsSchema>;
export type ThreadScore = z.infer<typeof scoreSchema>;
export type ThreadText = z.infer<typeof textSchema>;
export type Finding = z.infer<typeof findingSchema>;
export type ThreadQuery = Record<string, string | number | boolean | readonly string[]>;

/** The cache key and API path of all threads, or of one. */
export function useThreadsAddress(threadId?: string) {
  const { id, apiPath } = useOrganization();
  const root = ["organizations", id, "threads"] as const;
  return threadId === undefined
    ? { queryKey: root, path: apiPath("/threads") as `/${string}` }
    : {
        queryKey: [...root, "one", threadId] as const,
        path: apiPath(`/threads/${encodeURIComponent(threadId)}`) as `/${string}`,
      };
}

/** Loads every list and thread again, because one change can show in all of them. */
export function useRefreshThreads() {
  const queryClient = useQueryClient();
  const { id } = useOrganization();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["organizations", id, "threads"] }),
    [queryClient, id],
  );
}

export function useThreads(query: ThreadQuery, page: number) {
  const { queryKey, path } = useThreadsAddress();
  return useQuery({
    queryKey: [...queryKey, "list", query, page],
    queryFn: ({ signal }) =>
      api.get(path, pageSchema, { signal, query: { ...query, page, page_size: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  });
}

export function useThread(threadId: string) {
  const { queryKey, path } = useThreadsAddress(threadId);
  return useQuery({
    queryKey: [...queryKey, "details"],
    queryFn: ({ signal }) => api.get(path, detailsSchema, { signal }),
  });
}

/** What someone pasted for the thread, or null. */
export function useThreadText(threadId: string) {
  const { queryKey, path } = useThreadsAddress(threadId);
  return useQuery({
    queryKey: [...queryKey, "text"],
    queryFn: async ({ signal }) => {
      try {
        return await api.get(`${path}/text`, textSchema, { signal });
      } catch (error) {
        if (error instanceof ApiError && error.code === "no_thread_text") return null;
        throw error;
      }
    },
  });
}

/** Everyone who may open threads. An analyst may not. */
export function useAssignableMembers() {
  const { id, apiPath } = useOrganization();
  return useQuery({
    queryKey: ["organizations", id, "members", "assignable"],
    queryFn: async ({ signal }) => {
      const members: z.infer<typeof membersSchema>["items"] = [];
      let total: number;
      do {
        const page = await api.get(apiPath("/members"), membersSchema, {
          signal,
          query: { limit: 100, offset: members.length },
        });
        members.push(...page.items);
        total = page.items.length > 0 ? page.total : 0;
      } while (members.length < total);
      return members.filter(({ roles }) => roles.some((role) => role !== "analyst"));
    },
  });
}
