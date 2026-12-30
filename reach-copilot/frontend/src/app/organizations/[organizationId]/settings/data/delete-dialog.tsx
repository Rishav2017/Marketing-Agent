"use client";

import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { api } from "@/lib/api/client";
import { continueAt } from "@/lib/auth/session";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";

/** Refusals that belong to one input. */
const inputOf: Record<string, string> = { wrong_name: "name", wrong_password: "password" };

/** Needs the name typed out and the password, so nobody confirms it by accident. */
export function DeleteDialog({ onClose }: { onClose: () => void }) {
  const { name, apiPath } = useOrganization();
  const schema = z.object({
    name: z
      .string()
      .trim()
      .refine((typed) => typed === name, "Type the name exactly as it is shown above."),
    password: z.string().min(1, "Enter your password."),
  });
  const { register, submit, problem, formState } = useApiForm(schema, {
    defaultValues: { name: "", password: "" },
    fieldsOf: (error) =>
      Object.hasOwn(inputOf, error.code)
        ? [{ field: inputOf[error.code], message: error.message }]
        : error.fields,
  });
  const { errors, isSubmitting } = formState;

  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!isSubmitting) onClose();
      }}
      title="Delete this organization?"
      description="All of its data is deleted at once, for everyone. This cannot be undone."
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={submit(async (values) => {
          await api.post(apiPath("/deletion"), z.undefined(), values);
          // The start page leads to the person's other organizations, if any.
          await continueAt("/");
        })}
      >
        <p>
          To confirm, type the name of the organization:{" "}
          <strong className="font-medium wrap-anywhere">{name}</strong>
        </p>
        <FormField label="Organization name" error={errors.name?.message}>
          <Input autoComplete="off" autoCapitalize="none" spellCheck={false} {...register("name")} />
        </FormField>
        <FormField label="Your password" error={errors.password?.message}>
          <PasswordInput autoComplete="current-password" {...register("password")} />
        </FormField>
        <FormProblem error={problem} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={isSubmitting} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" loading={isSubmitting}>
            Delete for good
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
