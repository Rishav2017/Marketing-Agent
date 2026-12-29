import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";

export const MAX_FAQS = 50;
export const MAX_PHRASINGS = 10;

export const appSchema = z.object({
  enabled: z.boolean(),
  subreddit: z.string().nullable(),
  operator: z.string(),
  faqs: z.number(),
  approved_faqs: z.number(),
  exported_at: z.string().nullable(),
  changed_since_export: z.boolean(),
});
export type App = z.infer<typeof appSchema>;

export const faqSchema = z.object({
  id: z.string(),
  question: z.string(),
  phrasings: z.array(z.string()),
  answer: z.string(),
  version: z.number(),
  approved_at: z.string().nullable(),
});
export type Faq = z.infer<typeof faqSchema>;

const faqPage = z.object({ items: z.array(faqSchema), total: z.number() });

function useKey() {
  return ["organizations", useOrganization().id, "subreddit-app"];
}

/** Whether it is on, and how many answers it has. */
export function useSubredditAppSettings() {
  const { can, apiPath } = useOrganization();
  return useQuery({
    queryKey: [...useKey(), "settings"],
    queryFn: ({ signal }) => api.get(apiPath("/subreddit-app"), appSchema, { signal }),
    enabled: can("manage_integrations"),
  });
}

export function useSubredditApp() {
  const { can, apiPath } = useOrganization();
  const client = useQueryClient();
  const key = useKey();
  const app = useSubredditAppSettings();
  const faqs = useQuery({
    queryKey: [...key, "faqs"],
    // The server allows no more than this, so one page holds all of them.
    queryFn: ({ signal }) =>
      api.get(apiPath("/subreddit-app/faqs"), faqPage, {
        signal,
        query: { limit: MAX_FAQS },
      }),
    enabled: can("manage_integrations"),
  });
  return { app, faqs, refresh: () => client.invalidateQueries({ queryKey: key }) };
}
