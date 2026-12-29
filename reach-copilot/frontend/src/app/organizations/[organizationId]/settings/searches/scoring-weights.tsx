"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { useRefreshThreads } from "@/components/threads/thread-api";
import { DIMENSIONS } from "@/components/threads/wording";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { useJobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";
import { useUnsavedWarning } from "@/lib/use-unsaved-warning";
import { LoadError, LoadingRows } from "../parts";

/** The limit in scoring/router.py. */
const MAX_WEIGHT = 100;

const PARTS = [
  "buyer_intent",
  "product_relevance",
  "problem_alignment",
  "search_visibility",
  "audience_fit",
  "recency",
] as const;
type Part = (typeof PARTS)[number];

const HINTS: Record<Part, string> = {
  buyer_intent: "How close the author is to buying something.",
  product_relevance: "How well the thread fits what your product does.",
  problem_alignment: "How well their problem matches one you solve.",
  search_visibility: "How high the thread stands on Google.",
  audience_fit: "How much the author is like your customers.",
  recency: "How new the thread is.",
};

function everyPart<Value>(value: (part: Part) => Value) {
  return Object.fromEntries(PARTS.map((part) => [part, value(part)])) as Record<Part, Value>;
}

const weightsSchema = z.object(everyPart(() => z.number()));
const savedSchema = z.object({
  weights: weightsSchema,
  version: z.number(),
  defaults: weightsSchema,
});
const changedSchema = savedSchema.extend({ job_run_id: z.string().nullable() });
type Saved = z.infer<typeof savedSchema>;

const formSchema = z
  .object(
    everyPart(() =>
      z
        .string()
        .trim()
        .refine(
          (value) => /^\d+$/.test(value) && Number(value) <= MAX_WEIGHT,
          `Enter a whole number from 0 to ${MAX_WEIGHT}.`,
        ),
    ),
  )
  .refine((values) => PARTS.some((part) => Number(values[part]) > 0), {
    path: [PARTS[0]],
    message: "At least one part must count more than 0.",
  });

/** How much each part of a thread's score counts. */
export function ScoringWeights() {
  const { id, can, apiPath } = useOrganization();
  const client = useQueryClient();
  const queryKey = ["organizations", id, "scoring-weights"];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.get(apiPath("/scoring-weights"), savedSchema, { signal }),
    gcTime: 0, // the form always starts from the newest version
  });
  const [runId, setRunId] = useState<string | null>(null);
  const { data } = query;
  return (
    <Card
      title="How threads are scored"
      description="Each part of a thread is rated from 0 to 100. Its score is the average of these ratings, and a part with a higher weight counts more."
    >
      {!data ? (
        query.error ? (
          <LoadError title="The weights could not be loaded" query={query} />
        ) : (
          <LoadingRows label="Loading the weights" />
        )
      ) : can("manage_settings") ? (
        <WeightsForm
          saved={data}
          onSaved={async ({ job_run_id: started, ...saved }) => {
            if (started) setRunId(started);
            // A slower, older answer must not replace what was just saved.
            await client.cancelQueries({ queryKey });
            client.setQueryData(queryKey, saved);
          }}
          readLatest={async () => {
            const { data: latest, isSuccess } = await query.refetch();
            return isSuccess ? latest : undefined;
          }}
        />
      ) : (
        <>
          <dl className="grid max-w-form grid-cols-[1fr_auto] gap-x-4 gap-y-1">
            {PARTS.map((part) => (
              <div key={part} className="contents">
                <dt className="text-muted">{DIMENSIONS[part]}</dt>
                <dd className="text-right tabular-nums">{data.weights[part]}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted">Only an owner or admin can change this.</p>
        </>
      )}
      <Recalculation runId={runId} />
    </Card>
  );
}

interface WeightsFormProps {
  saved: Saved;
  onSaved: (changed: z.infer<typeof changedSchema>) => Promise<void>;
  /** Undefined if that failed. */
  readLatest: () => Promise<Saved | undefined>;
}

function WeightsForm({ saved, onSaved, readLatest }: WeightsFormProps) {
  const { apiPath } = useOrganization();
  const toast = useToast();
  // What the person sees and changes. A newer version in the background must not replace it, so
  // that saving is then refused.
  const [base, setBase] = useState(saved);
  const typed = (weights: Saved["weights"]) => everyPart((part) => String(weights[part]));
  const { register, submit, reset, problem, clearProblem, formState } = useApiForm(formSchema, {
    defaultValues: typed(base.weights),
  });
  const { errors, isSubmitting, isDirty } = formState;
  useUnsavedWarning(isDirty);

  function startFrom(version: Saved) {
    setBase(version);
    reset(typed(version.weights));
  }

  async function loadLatest() {
    const latest = await readLatest();
    if (!latest) {
      toast({ tone: "error", title: "The latest weights could not be loaded" });
      return;
    }
    clearProblem();
    startFrom(latest);
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={submit(async (values) => {
        const changed = await api.put(apiPath("/scoring-weights"), changedSchema, {
          ...everyPart((part) => Number(values[part])),
          version: base.version,
        });
        startFrom(changed);
        toast({ tone: "success", title: "Weights saved" });
        await onSaved(changed);
      })}
    >
      <p className="text-muted">
        Use whole numbers from 0 to {MAX_WEIGHT}. They need not add up to 100, and 0 leaves a part out.
        Saving calculates every score again, without asking the AI.
      </p>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {PARTS.map((part) => (
          <FormField
            key={part}
            label={DIMENSIONS[part]}
            hint={`${HINTS[part]} Default: ${base.defaults[part]}.`}
            error={errors[part]?.message}
          >
            <Input inputMode="numeric" maxLength={3} autoComplete="off" {...register(part)} />
          </FormField>
        ))}
      </div>
      <FormProblem error={problem}>
        {problem?.code === "weights_changed" && (
          <div>
            <Button variant="secondary" size="sm" onClick={() => void loadLatest()}>
              Drop my changes and load the latest
            </Button>
          </div>
        )}
      </FormProblem>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={isSubmitting} disabled={!isDirty}>
          Save weights
        </Button>
        <Button
          variant="secondary"
          disabled={isSubmitting}
          onClick={() => reset(typed(base.defaults), { keepDefaultValues: true })}
        >
          Fill in the defaults
        </Button>
      </div>
    </form>
  );
}

function Recalculation({ runId }: { runId: string | null }) {
  const { id } = useOrganization();
  const { run, error } = useJobRun(id, runId);
  const refresh = useRefreshThreads();
  const status = run?.status;
  useEffect(() => {
    if (status === "succeeded") void refresh();
  }, [status, refresh]);

  if (runId === null) return null;
  if (error || status === "failed") {
    return (
      <Notice tone="danger">
        {run?.error?.message ??
          "The weights are saved, but we could not follow the calculation of the scores."}
      </Notice>
    );
  }
  if (status === "succeeded") {
    return <Notice tone="success">Every score uses these weights now.</Notice>;
  }
  return (
    <p role="status" className="text-muted">
      The scores are being calculated again.
    </p>
  );
}
