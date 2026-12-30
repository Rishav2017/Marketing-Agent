import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { z } from "zod";
import type { SeriesSlot } from "@/components/charts/series";
import { api, ApiError } from "@/lib/api/client";
import { asSentence, describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";

const POLL_MS = 4000;
export const PAGE_SIZE = 25;
export const MAX_QUESTIONS = 50;
export const MAX_QUESTION_LENGTH = 300;

const weekSchema = z.object({
  week: z.string(),
  questions: z.number(),
  answered: z.number(),
  failed: z.number(),
  pending: z.number(),
  brand_mentions: z.number(),
  /** Null when there are no answers. That is not 0%. */
  mention_rate: z.number().nullable(),
  /** Null when nobody was mentioned. */
  share: z
    .object({ brand_mentions: z.number(), all_mentions: z.number(), share: z.number() })
    .nullable(),
  competitors: z.array(
    z.object({
      name: z.string(),
      mentions: z.number(),
      answers: z.number(),
      mention_rate: z.number(),
    }),
  ),
  change: z
    .object({ since_week: z.string(), questions: z.number(), difference: z.number() })
    .nullable(),
});

const enginesSchema = z.object({
  engines: z.array(z.object({ engine: z.string(), weeks: z.array(weekSchema) })),
});

const questionSchema = z.object({ id: z.string(), text: z.string(), active: z.boolean() });

const sourceSchema = z.object({
  url: z.string(),
  domain: z.string(),
  own_site: z.boolean().nullable(),
  thread_platform: z.string().nullable(),
  community: z.string().nullable(),
});

const answerSchema = z.object({
  id: z.string(),
  question: z.string(),
  status: z.enum(["pending", "answered", "failed"]),
  asked_at: z.string().nullable(),
  model: z.string().nullable(),
  answer: z.string().nullable(),
  error: z.string().nullable(),
  brand_mentioned: z.boolean().nullable(),
  brand_position: z.number().nullable(),
  /** Null when it could not be judged, "none" when the brand is not mentioned. */
  brand_sentiment: z.enum(["positive", "neutral", "negative", "none"]).nullable(),
  competitors: z
    .array(z.object({ name: z.string(), mentioned: z.boolean(), position: z.number().nullable() }))
    .nullable(),
  sources: z.array(sourceSchema),
  /** False when the engine answered from memory. Null when it did not say. */
  searched_web: z.boolean().nullable(),
  /** Characters `start` to `end` of the answer cite `sources[source - 1]`. */
  citation_marks: z.array(z.object({ source: z.number(), start: z.number(), end: z.number() })),
});

const citedSourceSchema = sourceSchema.extend({ answers: z.number(), first_week: z.string() });

export const runSchema = z.object({
  week: z.string(),
  answered: z.number(),
  failed: z.number(),
  pending: z.number(),
});
export const suggestionsSchema = z.object({ questions: z.array(z.string()) });
export const addedSchema = z.object({
  added: z.array(questionSchema),
  already_present: z.number(),
});
export { questionSchema };

const pageOf = <Item extends z.ZodType>(item: Item) =>
  z.object({ items: z.array(item), total: z.number() });

export type WeekNumbers = z.infer<typeof weekSchema>;
export type EngineNumbers = z.infer<typeof enginesSchema>["engines"][number];
export type Question = z.infer<typeof questionSchema>;
export type Answer = z.infer<typeof answerSchema>;
export type Source = z.infer<typeof sourceSchema>;

interface EngineLook {
  name: string;
  slot: SeriesSlot;
  /** We ask this engine without web search. See "AI visibility" in docs/architecture.md. */
  neverSearches?: boolean;
}

const ENGINES: Record<string, EngineLook> = {
  chatgpt: { name: "ChatGPT", slot: 1 },
  perplexity: { name: "Perplexity", slot: 2 },
  gemini: { name: "Gemini", slot: 3, neverSearches: true },
};
export const engineLook = (engine: string): EngineLook =>
  ENGINES[engine] ?? { name: engine, slot: 4 };

export const percent = (rate: number) => `${Math.round(rate * 100)}%`;
export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** Asking again can help with these, and the server says more than "not available". */
export function explain(error: Error) {
  if (!(error instanceof ApiError)) return "Something went wrong. Please try again.";
  if (error.code === "suggestions_unavailable") return asSentence(error.message);
  const [field] = error.fields;
  return field ? asSentence(field.message) : describeError(error);
}

export const requestId = (error: Error) => (error instanceof ApiError ? error.requestId : null);

function useKey() {
  const { id } = useOrganization();
  return (...rest: unknown[]) => ["organizations", id, "visibility", ...rest];
}

export function useRefresh() {
  const { id } = useOrganization();
  const client = useQueryClient();
  return useCallback(
    (what: "engines" | "questions") =>
      client.invalidateQueries({ queryKey: ["organizations", id, "visibility", what] }),
    [client, id],
  );
}

/** Progress over all engines in one week. */
export function progressOf(engines: readonly EngineNumbers[], week: string | undefined) {
  const total = { answered: 0, failed: 0, pending: 0 };
  for (const engine of engines) {
    const numbers = engine.weeks.find((item) => item.week === week);
    total.answered += numbers?.answered ?? 0;
    total.failed += numbers?.failed ?? 0;
    total.pending += numbers?.pending ?? 0;
  }
  return total;
}

export function latestWeek(engines: readonly EngineNumbers[]) {
  return engines
    .flatMap(({ weeks }) => weeks.map(({ week }) => week))
    .sort()
    .at(-1);
}

/** Asks again every few seconds while the latest check is still running. */
export function useEngines(weeks: number) {
  const { apiPath } = useOrganization();
  const key = useKey();
  return useQuery({
    queryKey: key("engines", weeks),
    queryFn: ({ signal }) =>
      api.get(apiPath("/visibility/engines"), enginesSchema, {
        query: { weeks },
        signal,
      }),
    select: ({ engines }) => engines,
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) => {
      const engines = state.data?.engines ?? [];
      return progressOf(engines, latestWeek(engines)).pending > 0 ? POLL_MS : false;
    },
  });
}

export function useQuestions() {
  const { apiPath } = useOrganization();
  const key = useKey();
  return useQuery({
    queryKey: key("questions"),
    queryFn: ({ signal }) =>
      api.get(apiPath("/visibility/questions"), pageOf(questionSchema), {
        query: { page_size: MAX_QUESTIONS },
        signal,
      }),
  });
}

export interface Slice {
  engine: string;
  week: string;
  /** Changes when new answers arrive, so the lists are read again. */
  version: string;
}

export const answerFilters = {
  all: {},
  mentioned: { brand_mentioned: true },
  absent: { brand_mentioned: false },
  answered: { status: "answered" },
  failed: { status: "failed" },
  pending: { status: "pending" },
} as const;
export type AnswerFilter = keyof typeof answerFilters;

export function useAnswers({ engine, week, version }: Slice, filter: AnswerFilter, page: number) {
  const { apiPath } = useOrganization();
  const key = useKey();
  return useQuery({
    queryKey: key("answers", engine, week, filter, page, version),
    queryFn: ({ signal }) =>
      api.get(apiPath("/visibility/answers"), pageOf(answerSchema), {
        query: { engine, week, ...answerFilters[filter], page, page_size: PAGE_SIZE },
        signal,
      }),
  });
}

export function useSources(
  { engine, week, version }: Slice,
  filter: { new?: boolean; threads?: boolean },
  page: number,
) {
  const { apiPath } = useOrganization();
  const key = useKey();
  return useQuery({
    queryKey: key("sources", engine, week, filter, page, version),
    queryFn: ({ signal }) =>
      api.get(apiPath("/visibility/sources"), pageOf(citedSourceSchema), {
        query: { engine, week, ...filter, page, page_size: PAGE_SIZE },
        signal,
      }),
  });
}
