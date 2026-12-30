import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { findingSchema } from "@/components/threads/thread-api";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";

export const PAGE_SIZE = 25;

const STATUSES = ["live", "removed", "locked", "deleted", "unknown"] as const;
export type PublishedStatus = (typeof STATUSES)[number];

export const checkSchema = z.object({
  id: z.string(),
  status: z.enum(STATUSES),
  upvotes: z.number().nullable(),
  checked_at: z.string(),
  checked_by_email: z.string().nullable(),
});

const summarySchema = z.object({
  id: z.string(),
  thread_id: z.string().nullable(),
  thread_title: z.string().nullable(),
  community: z.string().nullable(),
  url: z.string(),
  poster_name: z.string(),
  published_at: z.string(),
  status: z.enum(STATUSES),
  status_checked_at: z.string().nullable(),
  upvotes: z.number().nullable(),
  upvotes_checked_at: z.string().nullable(),
  google_position: z.number().nullable(),
  google_position_checked_at: z.string().nullable(),
});

const detailsSchema = summarySchema.extend({
  text: z.string().nullable(),
  mentions_product: z.boolean(),
  reddit_username: z.string(),
  checks: z.array(checkSchema),
  positions: z.array(findingSchema),
});

const filtersSchema = z.object({
  communities: z.array(z.string()),
  publishers: z.array(z.object({ poster_id: z.string(), name: z.string() })),
});

export type Check = z.infer<typeof checkSchema>;
export type PublishedSummary = z.infer<typeof summarySchema>;
export type PublishedDetails = z.infer<typeof detailsSchema>;
export type PublishedQuery = Record<string, string | null>;

/** The cache key and API path of all published replies. Reload them all after a new check. */
export function usePublishedAddress() {
  const { id, apiPath } = useOrganization();
  return {
    queryKey: ["organizations", id, "published-replies"] as const,
    path: apiPath("/published-replies") as `/${string}`,
  };
}

export function usePublishedReplies(query: PublishedQuery, page: number) {
  const { queryKey, path } = usePublishedAddress();
  return useQuery({
    queryKey: [...queryKey, "list", query, page],
    queryFn: ({ signal }) =>
      api.get(path, z.object({ items: z.array(summarySchema), total: z.number() }), {
        signal,
        query: { ...query, page, page_size: PAGE_SIZE },
      }),
    placeholderData: keepPreviousData,
  });
}

/** The subreddits and publishers that the list can be filtered by. */
export function usePublishedFilters() {
  const { queryKey, path } = usePublishedAddress();
  return useQuery({
    queryKey: [...queryKey, "filters"],
    queryFn: ({ signal }) => api.get(`${path}/filters`, filtersSchema, { signal }),
  });
}

export function usePublishedReply(id: string) {
  const { queryKey, path } = usePublishedAddress();
  return useQuery({
    queryKey: [...queryKey, "one", id],
    queryFn: ({ signal }) =>
      api.get(`${path}/${encodeURIComponent(id)}`, detailsSchema, { signal }),
  });
}
