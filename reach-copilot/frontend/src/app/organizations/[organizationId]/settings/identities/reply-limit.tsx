"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";
import { useUnsavedWarning } from "@/lib/use-unsaved-warning";
import { LoadError, LoadingRows } from "../parts";

/** The limit in replies/workflow_router.py. */
const MAX_LIMIT = 20;

const savedSchema = z.object({ daily_product_replies: z.number(), default: z.number() });
type Saved = z.infer<typeof savedSchema>;

const formSchema = z.object({
  daily_product_replies: z
    .string()
    .trim()
    .refine(
      (value) => /^\d+$/.test(value) && Number(value) <= MAX_LIMIT,
      `Enter a whole number from 0 to ${MAX_LIMIT}.`,
    ),
});

/** How many replies that name the product each person may post in a day. */
export function ReplyLimit() {
  const { id, can, apiPath } = useOrganization();
  const client = useQueryClient();
  const queryKey = ["organizations", id, "reply-limit"];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.get(apiPath("/reply-limit"), savedSchema, { signal }),
    gcTime: 0, // the form always starts from the newest limit
  });
  const { data } = query;
  return (
    <Card
      title="Daily limit"
      description="How many replies that name your product each person may post in a day. Many such replies in a short time look like spam. Other replies are not limited."
    >
      {!data ? (
        query.error ? (
          <LoadError title="The daily limit could not be loaded" query={query} />
        ) : (
          <LoadingRows label="Loading the daily limit" />
        )
      ) : can("manage_limits") ? (
        <LimitForm
          saved={data}
          onSaved={async (saved) => {
            // A slower, older answer must not replace what was just saved.
            await client.cancelQueries({ queryKey });
            client.setQueryData(queryKey, saved);
            // The open threads show how many are left.
            void client.invalidateQueries({ queryKey: ["organizations", id, "threads"] });
          }}
          readLatest={async () => {
            const { data: latest, isSuccess } = await query.refetch();
            return isSuccess ? latest : undefined;
          }}
        />
      ) : (
        <p>
          {data.daily_product_replies} a day for each person.{" "}
          <span className="text-muted">Only an owner or admin can change this.</span>
        </p>
      )}
    </Card>
  );
}

interface LimitFormProps {
  saved: Saved;
  onSaved: (saved: Saved) => Promise<void>;
  /** Undefined if that failed. */
  readLatest: () => Promise<Saved | undefined>;
}

function LimitForm({ saved, onSaved, readLatest }: LimitFormProps) {
  const { apiPath } = useOrganization();
  const toast = useToast();
  // What the person sees and changes. A newer limit in the background must not replace it, so
  // that saving is then refused.
  const [base, setBase] = useState(saved);
  const { register, submit, reset, problem, clearProblem, formState } = useApiForm(formSchema, {
    defaultValues: { daily_product_replies: String(base.daily_product_replies) },
  });
  const { errors, isSubmitting, isDirty } = formState;
  useUnsavedWarning(isDirty);

  function startFrom(limit: Saved) {
    setBase(limit);
    reset({ daily_product_replies: String(limit.daily_product_replies) });
  }

  async function loadLatest() {
    const latest = await readLatest();
    if (!latest) {
      toast({ tone: "error", title: "The latest limit could not be loaded" });
      return;
    }
    clearProblem();
    startFrom(latest);
  }

  return (
    <form
      noValidate
      className="flex max-w-form flex-col gap-4"
      onSubmit={submit(async (values) => {
        const changed = await api.put(apiPath("/reply-limit"), savedSchema, {
          daily_product_replies: Number(values.daily_product_replies),
          based_on: base.daily_product_replies,
        });
        startFrom(changed);
        toast({ tone: "success", title: "Daily limit saved" });
        await onSaved(changed);
      })}
    >
      <FormField
        label="Replies a day for each person"
        hint={`From 0 to ${MAX_LIMIT}. Default: ${base.default}. With 0, nobody can post a reply that names your product. A day starts at midnight UTC.`}
        error={errors.daily_product_replies?.message}
      >
        <Input
          inputMode="numeric"
          maxLength={2}
          autoComplete="off"
          {...register("daily_product_replies")}
        />
      </FormField>
      <FormProblem error={problem}>
        {problem?.code === "limit_changed" && (
          <div>
            <Button variant="secondary" size="sm" onClick={() => void loadLatest()}>
              Drop my change and load the latest
            </Button>
          </div>
        )}
      </FormProblem>
      <div>
        <Button type="submit" loading={isSubmitting} disabled={!isDirty}>
          Save limit
        </Button>
      </div>
    </form>
  );
}
