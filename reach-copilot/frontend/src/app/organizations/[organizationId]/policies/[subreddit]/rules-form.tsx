"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Controller, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormField } from "@/components/ui/form-field";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { Textarea } from "@/components/ui/textarea";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { MAX_RULES_LENGTH, proposalSchema, usePolicyAddress, type Proposal } from "../policy-api";

const schema = z
  .object({ rules: z.string(), hasNoRules: z.boolean() })
  .superRefine(({ rules, hasNoRules }, context) => {
    const problem = (message: string) =>
      context.addIssue({ code: "custom", path: ["rules"], message });
    if (hasNoRules) return;
    if (!rules.trim()) problem("Paste the rules, or tick the box if there are none.");
    else if (rules.length > MAX_RULES_LENGTH) {
      problem(`Use at most ${MAX_RULES_LENGTH.toLocaleString("en")} characters.`);
    }
  });

interface RulesFormProps {
  subreddit: string;
  onSent: () => void;
}

export function RulesForm({ subreddit, onSent }: RulesFormProps) {
  const queryClient = useQueryClient();
  const { path } = usePolicyAddress(subreddit);
  const { queryKey } = usePolicyAddress();
  const { control, register, handleSubmit, formState } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { rules: "", hasNoRules: false },
  });
  const [rules, hasNoRules] = useWatch({ control, name: ["rules", "hasNoRules"] });

  const send = useMutation<Proposal, ApiError, string>({
    mutationFn: (text) => api.post(`${path}/proposals`, proposalSchema, { rules_text: text }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      onSent();
    },
  });

  return (
    <form
      noValidate
      aria-label="Paste rules"
      className="flex flex-col gap-4"
      onSubmit={handleSubmit((values) => send.mutate(values.hasNoRules ? "" : values.rules))}
    >
      <p className="text-muted">
        Open{" "}
        <a
          href={`https://www.reddit.com/r/${encodeURIComponent(subreddit)}/about/rules`}
          target="_blank"
          rel="noopener noreferrer"
          className={linkClass}
        >
          the rules of r/{subreddit}
        </a>{" "}
        in a new tab, copy all of them and paste them here. We never read Reddit ourselves.
      </p>
      <FormField
        label="Rules"
        disabled={hasNoRules}
        error={formState.errors.rules?.message}
        hint={`${rules.length.toLocaleString("en")} of ${MAX_RULES_LENGTH.toLocaleString("en")} characters`}
      >
        <Textarea rows={10} disabled={hasNoRules} {...register("rules")} />
      </FormField>
      <Controller
        control={control}
        name="hasNoRules"
        render={({ field: { value, onChange, ...field } }) => (
          <Checkbox
            {...field}
            label="This subreddit has no written rules"
            checked={value}
            onCheckedChange={onChange}
          />
        )}
      />
      {send.error && <Notice tone="danger">{describeError(send.error)}</Notice>}
      <div>
        <Button type="submit" loading={send.isPending}>
          {hasNoRules ? "Continue without rules" : "Let the AI read them"}
        </Button>
      </div>
    </form>
  );
}
