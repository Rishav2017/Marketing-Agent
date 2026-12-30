import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import type { useOrganization } from "@/lib/organization";

const fact = z.object({ text: z.string(), origin: z.enum(["website", "ai_suggestion", "user"]) });

export type Fact = z.infer<typeof fact>;

export const productSchema = z.object({
  /** 0 until something is saved. */
  version: z.number(),
  updated_at: z.string().nullable(),
  facts: z.object({
    company_name: fact.nullable(),
    product_name: fact.nullable(),
    category: fact.nullable(),
    description: fact.nullable(),
    value_proposition: fact.nullable(),
    core_features: z.array(fact),
    target_audience: z.array(fact),
    customer_problems: z.array(fact),
    use_cases: z.array(fact),
    differentiators: z.array(fact),
    public_pricing: z.array(fact),
  }),
});

export type Product = z.infer<typeof productSchema>;

export const singleFacts = [
  { name: "company_name", label: "Company name", maxLength: 200 },
  { name: "product_name", label: "Product name", maxLength: 200 },
  { name: "category", label: "Category", maxLength: 200 },
  { name: "description", label: "Description", maxLength: 3000 },
  { name: "value_proposition", label: "Main benefit", maxLength: 500 },
] as const;

export const listFacts = [
  { name: "core_features", label: "Main features" },
  { name: "target_audience", label: "Who it is for" },
  { name: "customer_problems", label: "Problems it solves" },
  { name: "use_cases", label: "Use cases" },
  { name: "differentiators", label: "What makes it different" },
  { name: "public_pricing", label: "Public pricing" },
] as const;

export function productQuery({ id, apiPath }: ReturnType<typeof useOrganization>) {
  return queryOptions({
    queryKey: ["organizations", id, "product"],
    queryFn: ({ signal }) => api.get(apiPath("/product"), productSchema, { signal }),
  });
}
