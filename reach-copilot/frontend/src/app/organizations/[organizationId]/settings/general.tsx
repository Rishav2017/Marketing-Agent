"use client";

import { useQueryClient } from "@tanstack/react-query";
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

const schema = z.object({
  name: z.string().trim().min(1, "Enter the name of your organization."),
});

export function General() {
  const { name, can } = useOrganization();
  if (can("manage_settings")) return <NameForm />;
  return (
    <Card title="Organization name" description="Only an owner or admin can change it.">
      <p className="wrap-anywhere">{name}</p>
    </Card>
  );
}

function NameForm() {
  const { id, name, apiPath } = useOrganization();
  const client = useQueryClient();
  const toast = useToast();
  const { register, submit, reset, problem, formState } = useApiForm(schema, {
    defaultValues: { name },
  });

  return (
    <Card title="Organization name" description="Everyone in your organization sees this name.">
      <form
        noValidate
        className="flex max-w-form flex-col gap-4"
        onSubmit={submit(async (values) => {
          const saved = await api.patch(apiPath(""), schema, values);
          reset(saved);
          toast({ tone: "success", title: "Name saved" });
          // The name is part of the session. It also counts in disclosure statements.
          await client.invalidateQueries({ queryKey: ["session"] });
          await client.invalidateQueries({ queryKey: ["organizations", id] });
        })}
      >
        <FormProblem error={problem} />
        <FormField
          label="Name"
          hint="Until your product profile has a company name, disclosure statements must use this one."
          error={formState.errors.name?.message}
        >
          <Input autoComplete="organization" maxLength={200} {...register("name")} />
        </FormField>
        <div>
          <Button type="submit" loading={formState.isSubmitting}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  );
}
