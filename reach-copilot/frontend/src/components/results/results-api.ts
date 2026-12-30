import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useOrganization } from "@/lib/organization";

// The names in src/reach_copilot/results/models.py.
const metric = z.enum(["visits", "leads"]);
const label = z.enum(["measured", "attributed", "estimated"]);
const evidence = z.enum(["tagged_link", "referrer", "told_us", "own_records", "estimate"]);

export type Metric = z.infer<typeof metric>;
export type Label = z.infer<typeof label>;
export type Evidence = z.infer<typeof evidence>;

export const resultSchema = z.object({
  id: z.string(),
  metric,
  published_reply_id: z.string().nullable(),
  happened_on: z.string(),
  amount: z.number(),
  source: z.enum(["by_hand", "import", "tagged_link"]),
  evidence,
  label,
});

export const resultsPageSchema = z.object({
  totals: z.array(z.object({ metric, label, amount: z.number() })),
  campaign: z.string().nullable(),
  items: z.array(resultSchema),
  total: z.number(),
  page: z.number(),
  page_size: z.number(),
});

export const importPreviewSchema = z.object({
  preview: z.string(),
  to_add: z.array(
    z.object({
      line: z.number(),
      metric,
      happened_on: z.string(),
      amount: z.number(),
      evidence,
      label,
      published_reply_id: z.string().nullable(),
      thread_title: z.string().nullable(),
    }),
  ),
  already_recorded: z.number(),
  problems: z.array(z.object({ line: z.number(), message: z.string() })),
  ignored_columns: z.array(z.string()),
});

export const importedSchema = z.object({
  added: z.number(),
  already_recorded: z.number(),
  left_out: z.number(),
});

export type Result = z.infer<typeof resultSchema>;
export type ResultsPage = z.infer<typeof resultsPageSchema>;
export type ImportPreview = z.infer<typeof importPreviewSchema>;

export function useResultsAddress() {
  const { id, apiPath } = useOrganization();
  const queryClient = useQueryClient();
  const queryKey = ["organizations", id, "results"];
  return {
    path: apiPath("/results"),
    queryKey,
    refresh: () => queryClient.invalidateQueries({ queryKey }),
  };
}
