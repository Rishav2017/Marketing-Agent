import { z } from "zod";

export const itemSchema = z.object({
  id: z.string(),
  text: z.string(),
  origin: z.enum(["website", "ai_suggestion", "user", "generated"]),
  active: z.boolean(),
});

export type Item = z.infer<typeof itemSchema>;

export const itemPage = z.object({ items: z.array(itemSchema), total: z.number() });
export const addedItems = z.object({ added: z.array(itemSchema), already_present: z.number() });

/** The four lists. The names are the last part of their API addresses. */
export const lists = {
  keywords: {
    title: "Keywords",
    one: "keyword",
    many: "keywords",
    maxLength: 100,
    description: "Words people use when they need what you make.",
    example: "invoice software",
    removal: "Searches made from it go too, except ones you wrote or paused.",
  },
  competitors: {
    title: "Competitors",
    one: "competitor",
    many: "competitors",
    maxLength: 100,
    description: "Products people compare with yours.",
    example: "the name of another product",
    removal: "Searches made from it go too, except ones you wrote or paused.",
  },
  "search-queries": {
    title: "Search queries",
    one: "search query",
    many: "search queries",
    maxLength: 200,
    description: "What we look up on Google to find conversations. Your keywords and competitors add their own.",
    example: "best invoice software for freelancers",
    removal: "Keywords and competitors will not bring it back.",
  },
  subreddits: {
    title: "Subreddits",
    one: "subreddit",
    many: "subreddits",
    maxLength: 200,
    description:
      "Communities where your buyers talk. Once a week, a scan searches each for your keywords.",
    example: "r/freelance",
    removal: "Scans stop searching it. Its confirmed rules stay saved.",
  },
} as const;

export type ListName = keyof typeof lists;

/** What a change to any list can alter: the list, the queries built from it and their number. */
export function changedKeys(organizationId: string, list: ListName) {
  return [list, "search-queries", "discovery"].map((name) => ["organizations", organizationId, name]);
}

export function shownText(list: ListName, text: string) {
  return list === "subreddits" ? `r/${text}` : text;
}

export function counted(count: number, { one, many }: { one: string; many: string }) {
  return `${count} ${count === 1 ? one : many}`;
}
