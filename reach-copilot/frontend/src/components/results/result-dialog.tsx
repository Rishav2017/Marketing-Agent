"use client";

import { useState } from "react";
import { Controller } from "react-hook-form";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { useApiForm } from "@/lib/use-api-form";
import { resultSchema, useResultsAddress, type Evidence, type Result } from "./results-api";
import { EVIDENCE, evidenceFor, LABELS, METRICS } from "./wording";

const formSchema = z.object({
  metric: resultSchema.shape.metric,
  happened_on: z.string().min(1, "Choose the day."),
  amount: z
    .string()
    .trim()
    .regex(/^[1-9]\d{0,6}$/, "Enter a whole number from 1 to 1,000,000."),
  evidence: resultSchema.shape.evidence,
});

const FIELD_OF_CODE: Record<string, string> = {
  invalid_amount: "amount",
  invalid_day: "happened_on",
  invalid_evidence: "evidence",
};

/** The refusals of results/service.py are each about one input. */
const besideTheInput = (error: ApiError) =>
  Object.hasOwn(FIELD_OF_CODE, error.code)
    ? [{ field: FIELD_OF_CODE[error.code], message: error.message }]
    : error.fields;

const LABEL_OF: Record<Evidence, keyof typeof LABELS> = {
  tagged_link: "measured",
  own_records: "measured",
  referrer: "attributed",
  told_us: "attributed",
  estimate: "estimated",
};

/** Today where the person is, as 2026-12-31. */
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

interface ResultDialogProps {
  /** Null to add one. */
  result: Result | null;
  publishedReplyId: string | null;
  onClose: () => void;
}

export function ResultDialog({ result, publishedReplyId, onClose }: ResultDialogProps) {
  const { path, refresh } = useResultsAddress();
  const toast = useToast();
  const credited = publishedReplyId !== null;
  const firstMetric = result?.metric ?? (credited ? "visits" : "leads");
  const [lastDay] = useState(today);
  const { register, control, watch, setValue, submit, problem, formState } = useApiForm(formSchema, {
    defaultValues: {
      metric: firstMetric,
      happened_on: result?.happened_on ?? lastDay,
      amount: result ? String(result.amount) : "",
      evidence: result?.evidence ?? evidenceFor(firstMetric, credited)[0],
    },
    fieldsOf: besideTheInput,
  });
  const [metric, evidence] = watch(["metric", "evidence"]);
  const { errors } = formState;

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={result ? "Correct this number" : credited ? "Add visits or leads" : "Add leads"}
      description="Only the number is kept. Leave out names and email addresses."
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={submit(async ({ amount, ...values }) => {
          const body = { ...values, amount: Number(amount), published_reply_id: publishedReplyId };
          if (result) await api.put(`${path}/${result.id}`, resultSchema, body);
          else await api.post(path, resultSchema, body);
          toast({ tone: "success", title: result ? "Number corrected" : "Number added" });
          onClose();
          await refresh();
        })}
      >
        <FormProblem error={problem} />
        {credited && (
          <FormField label="What" error={errors.metric?.message}>
            <Controller
              control={control}
              name="metric"
              render={({ field: { onChange, ...field } }) => (
                <Select
                  {...field}
                  options={(["visits", "leads"] as const).map((value) => ({
                    value,
                    label: METRICS[value],
                  }))}
                  onValueChange={(value) => {
                    onChange(value);
                    const choices = evidenceFor(value, credited);
                    if (!choices.includes(evidence)) setValue("evidence", choices[0]);
                  }}
                />
              )}
            />
          </FormField>
        )}
        <FormField label="How many" error={errors.amount?.message}>
          <Input inputMode="numeric" autoComplete="off" {...register("amount")} />
        </FormField>
        <FormField label="Day" error={errors.happened_on?.message}>
          <Input type="date" max={lastDay} {...register("happened_on")} />
        </FormField>
        <FormField
          label="How you know"
          hint={
            <>
              Shown as{" "}
              <Badge tone={LABELS[LABEL_OF[evidence]].tone}>{LABELS[LABEL_OF[evidence]].name}</Badge>
              {credited && metric === "leads" && ". Without evidence, a lead is not credited to a reply."}
            </>
          }
          error={errors.evidence?.message}
        >
          <Controller
            control={control}
            name="evidence"
            render={({ field: { onChange, ...field } }) => (
              <Select
                {...field}
                options={evidenceFor(metric, credited).map((value) => ({
                  value,
                  label: EVIDENCE[value],
                }))}
                onValueChange={onChange}
              />
            )}
          />
        </FormField>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={formState.isSubmitting}>
            {result ? "Save" : "Add"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
