"use client";

import { useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";
import { toLines } from "../lines";
import {
  listFacts,
  productQuery,
  productSchema,
  singleFacts,
  type Fact,
  type Product,
} from "./product";

const MAX_LINES = 30;

const text = z.string();
const lines = z
  .string()
  .refine((value) => toLines(value).length <= MAX_LINES, `Use at most ${MAX_LINES} lines.`);

const schema = z.object({
  company_name: text,
  product_name: text,
  category: text,
  description: text,
  value_proposition: text,
  core_features: lines,
  target_audience: lines,
  customer_problems: lines,
  use_cases: lines,
  differentiators: lines,
  public_pricing: lines,
});

const joined = (facts: Fact[]) => facts.map((fact) => fact.text).join("\n");

function startingValues(facts: Product["facts"]): z.infer<typeof schema> {
  return {
    company_name: facts.company_name?.text ?? "",
    product_name: facts.product_name?.text ?? "",
    category: facts.category?.text ?? "",
    description: facts.description?.text ?? "",
    value_proposition: facts.value_proposition?.text ?? "",
    core_features: joined(facts.core_features),
    target_audience: joined(facts.target_audience),
    customer_problems: joined(facts.customer_problems),
    use_cases: joined(facts.use_cases),
    differentiators: joined(facts.differentiators),
    public_pricing: joined(facts.public_pricing),
  };
}

export function ProductForm({
  product,
  onLatest,
  onClose,
}: {
  product: Product;
  /** Start again from a version someone else saved. */
  onLatest: (latest: Product) => void;
  onClose: () => void;
}) {
  const organization = useOrganization();
  const client = useQueryClient();
  const toast = useToast();
  const { register, submit, problem, formState } = useApiForm(schema, {
    defaultValues: startingValues(product.facts),
  });
  const { errors, isSubmitting } = formState;
  const query = productQuery(organization);

  async function loadLatest() {
    try {
      onLatest(await client.fetchQuery({ ...query, staleTime: 0 }));
    } catch {
      toast({ tone: "error", title: "The latest version could not be loaded" });
    }
  }

  return (
    <form
      noValidate
      className="flex max-w-prose flex-col gap-4"
      onSubmit={submit(async (values) => {
        const changes = {
          ...values,
          ...Object.fromEntries(listFacts.map(({ name }) => [name, toLines(values[name])])),
          version: product.version,
        };
        const saved = await api.patch(organization.apiPath("/product"), productSchema, changes);
        // A slower, older answer must not replace what was just saved.
        await client.cancelQueries({ queryKey: query.queryKey });
        client.setQueryData(query.queryKey, saved);
        // The company's name decides whether disclosure statements are still right.
        void client.invalidateQueries({ queryKey: ["organizations", organization.id, "posters"] });
        toast({ tone: "success", title: "Product profile saved" });
        onClose();
      })}
    >
      {singleFacts.map(({ name, label, maxLength }, index) => (
        <FormField
          key={name}
          label={label}
          hint={name === "company_name" ? "Disclosure statements must name this company." : undefined}
          error={errors[name]?.message}
        >
          {maxLength > 200 ? (
            <Textarea
              rows={name === "description" ? 5 : 2}
              maxLength={maxLength}
              {...register(name)}
            />
          ) : (
            <Input autoFocus={index === 0} maxLength={maxLength} {...register(name)} />
          )}
        </FormField>
      ))}
      {listFacts.map(({ name, label }) => (
        <FormField key={name} label={label} hint="One per line." error={errors[name]?.message}>
          <Textarea rows={4} {...register(name)} />
        </FormField>
      ))}
      <FormProblem error={problem}>
        {problem?.code === "profile_changed" && (
          <div>
            <Button variant="secondary" size="sm" onClick={loadLatest}>
              Drop my changes and load the latest
            </Button>
          </div>
        )}
      </FormProblem>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={isSubmitting}>
          Save
        </Button>
        <Button variant="secondary" disabled={isSubmitting} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
