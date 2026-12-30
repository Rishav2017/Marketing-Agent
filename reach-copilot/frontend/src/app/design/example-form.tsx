"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";

const roles = [
  { value: "founder", label: "Founder" },
  { value: "marketing", label: "Marketing" },
  { value: "support", label: "Support" },
] as const;

const schema = z.object({
  name: z.string().trim().min(1, "Enter your name."),
  role: z.enum(["founder", "marketing", "support"], { error: "Choose your role." }),
  disclosure: z.string().trim().min(10, "Write at least 10 characters."),
  agreed: z.literal(true, { error: "Tick this to continue." }),
});

/** Shows how the field components work with React Hook Form and Zod. */
export function ExampleForm() {
  const toast = useToast();
  const { control, register, handleSubmit, formState } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { name: "", disclosure: "" },
  });
  const { errors } = formState;

  return (
    <form
      noValidate
      aria-label="Example form"
      className="flex flex-col gap-4"
      onSubmit={handleSubmit(({ name }) =>
        toast({ tone: "success", title: "Form is valid", description: `Hello, ${name}.` }),
      )}
    >
      <FormField label="Name" error={errors.name?.message}>
        <Input autoComplete="name" {...register("name")} />
      </FormField>
      <Controller
        control={control}
        name="role"
        render={({ field: { onChange, value, ...field } }) => (
          <FormField label="Role" error={errors.role?.message}>
            <Select {...field} value={value ?? null} onValueChange={onChange} options={roles} />
          </FormField>
        )}
      />
      <FormField
        label="Disclosure line"
        hint="Added to every reply, so readers know who you work for."
        error={errors.disclosure?.message}
      >
        <Textarea rows={2} {...register("disclosure")} />
      </FormField>
      <Controller
        control={control}
        name="agreed"
        render={({ field: { onChange, value, ...field } }) => (
          <Checkbox
            {...field}
            label="I will post every reply myself"
            checked={value ?? false}
            onCheckedChange={onChange}
            error={errors.agreed?.message}
          />
        )}
      />
      <div>
        <Button type="submit">Check the form</Button>
      </div>
    </form>
  );
}
