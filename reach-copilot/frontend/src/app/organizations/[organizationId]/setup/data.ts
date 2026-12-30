import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { DISCOVERY_LISTS, type DiscoveryName } from "./fields";

const fact = z.object({
  text: z.string(),
  origin: z.enum(["website", "ai_suggestion", "user"]),
  quote: z.string().nullish(),
  page_url: z.string().nullish(),
});
export type Fact = z.infer<typeof fact>;

const single = fact.nullable();
const list = z.array(fact);

const productFacts = z.object({
  company_name: single,
  product_name: single,
  category: single,
  value_proposition: single,
  description: single,
  core_features: list,
  target_audience: list,
  customer_problems: list,
  use_cases: list,
  differentiators: list,
  public_pricing: list,
});
export type ProductFacts = z.infer<typeof productFacts>;

export const productView = z.object({
  version: z.number(),
  updated_at: z.string().nullable(),
  facts: productFacts,
});

export const suggestionView = z.object({
  id: z.string(),
  status: z.enum(["running", "ready", "failed"]),
  website_url: z.string(),
  created_at: z.string(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  result: z
    .object({
      profile: z.object({
        product: productFacts,
        competitors: list,
        keywords: list,
        search_queries: list,
        subreddits: list,
      }),
      pages_read: z.array(z.string()),
      incomplete: z.boolean(),
    })
    .nullable(),
});
export type Suggestion = z.infer<typeof suggestionView>;

const itemPage = z.object({ items: z.array(z.object({ text: z.string() })), total: z.number() });
const PAGE_SIZE = 100;

/** What is saved today. The lists are null for someone who may not change them. */
export interface Saved {
  version: number;
  updatedAt: string | null;
  facts: ProductFacts;
  websiteUrl: string | null;
  lists: Record<DiscoveryName, string[]> | null;
}

export function useSetupKeys() {
  const { id } = useOrganization();
  return {
    organization: ["organizations", id],
    saved: ["organizations", id, "setup"],
    suggestion: ["organizations", id, "profile-suggestion"],
  };
}

export function useSaved() {
  const { apiPath, can } = useOrganization();
  const withLists = can("manage_discovery");

  async function readList(path: string, signal: AbortSignal) {
    const texts: string[] = [];
    for (let page = 1; ; page++) {
      const query = { page, page_size: PAGE_SIZE };
      const { items, total } = await api.get(apiPath(path), itemPage, { query, signal });
      texts.push(...items.map(({ text }) => text));
      if (items.length === 0 || page * PAGE_SIZE >= total) return texts;
    }
  }

  return useQuery({
    queryKey: useSetupKeys().saved,
    queryFn: async ({ signal }): Promise<Saved> => {
      const organization = z.object({ website_url: z.string().nullable() });
      const [product, { website_url }, lists] = await Promise.all([
        api.get(apiPath("/product"), productView, { signal }),
        api.get(apiPath(""), organization, { signal }),
        withLists ? Promise.all(DISCOVERY_LISTS.map(({ path }) => readList(path, signal))) : null,
      ]);
      return {
        version: product.version,
        updatedAt: product.updated_at,
        facts: product.facts,
        websiteUrl: website_url,
        lists: lists && {
          competitors: lists[0],
          keywords: lists[1],
          search_queries: lists[2],
          subreddits: lists[3],
        },
      };
    },
  });
}

/** Looks again every two seconds while the website is being read. */
export function useSuggestion() {
  const { apiPath } = useOrganization();
  return useQuery({
    queryKey: useSetupKeys().suggestion,
    queryFn: ({ signal }) =>
      api.get(apiPath("/profile-suggestion"), suggestionView.nullable(), { signal }),
    refetchInterval: ({ state }) => (state.data?.status === "running" ? 2000 : false),
  });
}
