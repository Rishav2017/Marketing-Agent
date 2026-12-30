"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { LoadError, LoadingRows } from "../parts";
import { amountOf } from "./amounts";

const priceSchema = z.object({
  /** Null for every country without a price of its own. */
  country: z.string().nullable(),
  currency: z.string(),
  per_month: z.coerce.number(),
});
const planSchema = z.object({
  name: z.string(),
  prices: z.array(priceSchema),
  limits: z.array(
    z.object({ meter: z.string(), label: z.string(), limit: z.number(), monthly: z.boolean() }),
  ),
  contact_email: z.string().nullable(),
});
type Price = z.infer<typeof priceSchema>;

const countries = new Intl.DisplayNames("en", { type: "region" });

function priceText({ currency, per_month: amount }: Price) {
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : undefined,
  }).format(amount);
}

/** What the plan costs and allows. Read-only: there is no payment in the app. */
export function PlanCard() {
  const { id, apiPath } = useOrganization();
  const query = useQuery({
    queryKey: ["organizations", id, "usage", "plan"],
    queryFn: ({ signal }) => api.get(apiPath("/usage/plan"), planSchema, { signal }),
  });
  const plan = query.data;
  return (
    <Card title="Your plan" description="Only owners see this.">
      {!plan ? (
        query.error ? (
          <LoadError title="Your plan could not be loaded" query={query} />
        ) : (
          <LoadingRows label="Loading your plan" />
        )
      ) : (
        <>
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-small text-muted">Plan</dt>
              <dd className="text-title font-semibold wrap-anywhere">{plan.name}</dd>
            </div>
            <div>
              <dt className="text-small text-muted">Price</dt>
              {plan.prices.map((price) => (
                <dd key={price.country ?? "general"}>
                  {price.country === null ? (
                    <>
                      <span className="text-title font-semibold tabular-nums">{priceText(price)}</span> a
                      month
                    </>
                  ) : (
                    `In ${countries.of(price.country)}: ${priceText(price)} a month`
                  )}
                </dd>
              ))}
            </div>
          </dl>
          <div className="flex flex-col gap-1">
            <h3 className="font-medium">What it includes</h3>
            <dl className="grid gap-x-8 gap-y-1 sm:grid-cols-2">
              {plan.limits.map(({ meter, label, limit, monthly }) => (
                <div key={meter} className="flex flex-wrap justify-between gap-x-4">
                  <dt className="text-muted">{label}</dt>
                  <dd className="tabular-nums">
                    {amountOf(meter, limit)}
                    {monthly && " a month"}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <p className="text-muted">
            These prices can still change, and the app does not charge you. To change your plan, contact
            us
            {plan.contact_email && (
              <>
                {" at "}
                <a href={`mailto:${plan.contact_email}`} className={`${linkClass} wrap-anywhere`}>
                  {plan.contact_email}
                </a>
              </>
            )}
            .
          </p>
        </>
      )}
    </Card>
  );
}
