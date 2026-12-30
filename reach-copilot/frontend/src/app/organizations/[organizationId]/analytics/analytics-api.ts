import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import type { Period } from "./period";

export const PAGE_SIZE = 25;

// The names in src/reach_copilot/analytics/figures.py, which also defines each figure.
const figureName = z.enum([
  "discovery_volume",
  "high_intent_opportunities",
  "opportunity_conversion",
  "approval_rate",
  "publishing_rate",
  "replies_published",
  "replies_live",
  "replies_removed",
  "reply_survival",
  "upvotes",
  "visits_measured",
  "visits_attributed",
  "visits_estimated",
  "leads_measured",
  "leads_attributed",
  "conversion_rate",
  "other_leads_measured",
  "other_leads_estimated",
]);

const figureSchema = z.object({
  name: figureName,
  /** A rate is from 0 to 1. Null always comes with a reason, and never means 0. */
  value: z.number().nullable(),
  numerator: z.number().nullable(),
  denominator: z.number().nullable(),
  reason: z.string().nullable(),
  note: z.string().nullable(),
  never_checked: z.number().nullable(),
});

const definitionSchema = z.object({
  name: figureName,
  title: z.string(),
  kind: z.enum(["count", "rate"]),
  label: z.enum(["measured", "attributed", "estimated"]),
  basis: z.enum(["our_records", "told_by_people"]),
  counts: z.string(),
  out_of: z.string().nullable(),
  date: z.string(),
  note: z.string().nullable(),
});

const periodSchema = z.object({ first_day: z.string(), last_day: z.string() });

const summarySchema = z.object({
  period: periodSchema,
  definitions: z.array(definitionSchema),
  figures: z.array(figureSchema),
});

const overTimeSchema = z.object({
  unit: z.enum(["day", "week", "month"]),
  parts: z.array(z.object({ period: periodSchema, figures: z.array(figureSchema) })),
});

const groupPageSchema = z.object({
  items: z.array(
    z.object({ key: z.string().nullable(), name: z.string(), figures: z.array(figureSchema) }),
  ),
  total: z.number(),
  page: z.number(),
  page_size: z.number(),
});

export type FigureName = z.infer<typeof figureName>;
export type Figure = z.infer<typeof figureSchema>;
export type Definition = z.infer<typeof definitionSchema>;
export type Definitions = Record<FigureName, Definition>;
export type OverTime = z.infer<typeof overTimeSchema>;

export type BreakdownBy = "community" | "keyword" | "publisher";
export interface Sort {
  /** Null sorts by name. */
  by: FigureName | null;
  descending: boolean;
}

const daysOf = ({ firstDay, lastDay }: Period) => ({ first_day: firstDay, last_day: lastDay });

export function useSummary(period: Period) {
  const { id, apiPath } = useOrganization();
  return useQuery({
    queryKey: ["organizations", id, "analytics", "summary", period],
    queryFn: ({ signal }) =>
      api.get(apiPath("/analytics"), summarySchema, { query: daysOf(period), signal }),
    placeholderData: keepPreviousData,
  });
}

export function useOverTime(period: Period) {
  const { id, apiPath } = useOrganization();
  return useQuery({
    queryKey: ["organizations", id, "analytics", "over-time", period],
    queryFn: ({ signal }) =>
      api.get(apiPath("/analytics/over-time"), overTimeSchema, { query: daysOf(period), signal }),
    placeholderData: keepPreviousData,
  });
}

export function useBreakdown(period: Period, by: BreakdownBy, sort: Sort, page: number) {
  const { id, apiPath } = useOrganization();
  return useQuery({
    queryKey: ["organizations", id, "analytics", "breakdown", period, by, sort, page],
    queryFn: ({ signal }) =>
      api.get(apiPath("/analytics/breakdown"), groupPageSchema, {
        query: {
          ...daysOf(period),
          by,
          sort: sort.by,
          descending: sort.descending,
          page,
          page_size: PAGE_SIZE,
        },
        signal,
      }),
    placeholderData: keepPreviousData,
  });
}

export function useExportAddress({ firstDay, lastDay }: Period) {
  const { apiPath } = useOrganization();
  const days = new URLSearchParams({ first_day: firstDay, last_day: lastDay });
  return `/api/v1${apiPath("/analytics/export")}?${days}`;
}

export const definitionsByName = (definitions: readonly Definition[]) =>
  Object.fromEntries(definitions.map((one) => [one.name, one])) as Definitions;

export const figureOf = (figures: readonly Figure[], name: FigureName) =>
  figures.find((figure) => figure.name === name)!;

const percent = new Intl.NumberFormat("en", { style: "percent", maximumFractionDigits: 1 });
export const formatValue = (value: number, kind: Definition["kind"]) =>
  kind === "rate" ? percent.format(value) : value.toLocaleString("en");

/** The counts behind a rate, such as "2 of 3". */
export const countsOf = ({ numerator, denominator }: Figure) =>
  denominator === null
    ? null
    : `${(numerator ?? 0).toLocaleString("en")} of ${denominator.toLocaleString("en")}`;
