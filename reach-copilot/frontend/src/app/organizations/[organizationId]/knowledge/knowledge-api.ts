import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";

const POLL_MS = 3000;
export const PAGE_SIZE = 25;
export const PASSAGES_PAGE_SIZE = 20;

/** The limits in src/reach_copilot/knowledge. */
export const MAX_FILE_MEGABYTES = 20;
export const MAX_PASTED_CHARACTERS = 200_000;
export const MAX_NAME_LENGTH = 200;
export const MAX_PAGES_AT_ONCE = 20;
export const MAX_QUESTION_LENGTH = 1000;
export const FILE_ENDINGS = [".pdf", ".docx", ".html", ".htm", ".txt", ".text", ".md", ".markdown"];

const kind = z.enum(["file", "web_page", "text"]);
const status = z.enum(["queued", "processing", "ready", "failed"]);

export const sourceSchema = z.object({
  id: z.string(),
  kind,
  category: z.enum(["website", "product_docs", "faq", "internal"]),
  name: z.string(),
  url: z.string().nullable(),
  size_bytes: z.number().nullable(),
  created_at: z.string(),
  status,
  /** The message is written for customers. */
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  last_indexed_at: z.string().nullable(),
  chunk_count: z.number(),
  needs_reindex: z.boolean(),
});

export const addedPagesSchema = z.object({
  added: z.array(sourceSchema),
  already_present: z.number(),
});

const passageSchema = z.object({
  heading: z.string().nullable(),
  page: z.number().nullable(),
  text: z.string(),
});

export const foundSchema = z.object({
  passages: z.array(
    passageSchema.extend({
      source_id: z.string(),
      source_name: z.string(),
      url: z.string().nullable(),
    }),
  ),
});

export type Source = z.infer<typeof sourceSchema>;
export type Status = z.infer<typeof status>;
export type Kind = z.infer<typeof kind>;
export type Category = Source["category"];
export type Passage = z.infer<typeof passageSchema>;
export type Found = z.infer<typeof foundSchema>;

export interface Filters {
  search: string;
  status: Status | "all";
  kind: Kind | "all";
}

export function isUnderWay({ status }: Source) {
  return status === "queued" || status === "processing";
}

/** The cache key and API path of all sources. */
export function useSourcesAddress() {
  const { id, apiPath } = useOrganization();
  return {
    queryKey: ["organizations", id, "knowledge"] as const,
    path: apiPath("/knowledge/sources") as `/${string}`,
  };
}

/** Asks again while any source on the page is still being read. */
export function useSources({ search, status, kind }: Filters, page: number) {
  const { queryKey, path } = useSourcesAddress();
  return useQuery({
    queryKey: [...queryKey, "list", search, status, kind, page],
    queryFn: ({ signal }) =>
      api.get(path, z.object({ items: z.array(sourceSchema), total: z.number() }), {
        signal,
        query: {
          search: search || null,
          status: status === "all" ? null : status,
          kind: kind === "all" ? null : kind,
          page,
          page_size: PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) => (state.data?.items.some(isUnderWay) ? POLL_MS : false),
  });
}

export function usePassages(source: Source, page: number, enabled: boolean) {
  const { queryKey, path } = useSourcesAddress();
  return useQuery({
    // Reading the source again gives other passages.
    queryKey: [...queryKey, "passages", source.id, source.last_indexed_at, page],
    queryFn: ({ signal }) =>
      api.get(
        `${path}/${source.id}/passages`,
        z.object({ items: z.array(passageSchema), total: z.number() }),
        { signal, query: { page, page_size: PASSAGES_PAGE_SIZE } },
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
}
