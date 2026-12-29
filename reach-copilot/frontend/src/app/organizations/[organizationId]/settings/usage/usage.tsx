"use client";

import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { amountOf } from "./amounts";
import { PlanCard } from "./plan-card";

const cost = { estimated_cost_usd: z.coerce.number(), unknown_cost: z.number() };

const usageSchema = z.object({
  resets_at: z.string(),
  plan: z.object({ name: z.string() }),
  limits: z.array(
    z.object({
      meter: z.string(),
      label: z.string(),
      used: z.number(),
      limit: z.number(),
      monthly: z.boolean(),
    }),
  ),
  active_members: z.number(),
  total: z.object(cost),
  by_day: z.array(
    z.object({
      day: z.string(),
      searches: z.number(),
      ai_analyses: z.number(),
      drafts: z.number(),
      visibility_checks: z.number(),
      ...cost,
    }),
  ),
  by_operation: z.array(
    z.object({
      operation: z.string(),
      purpose: z.string().nullable(),
      model: z.string(),
      count: z.number(),
      failed: z.number(),
      input_tokens: z.number(),
      output_tokens: z.number(),
      ...cost,
    }),
  ),
});

type UsageData = z.infer<typeof usageSchema>;
type Limit = UsageData["limits"][number];
type Cost = UsageData["total"];

/** Every date here is a UTC day, as the limits are. */
const longDate = new Intl.DateTimeFormat("en", { day: "numeric", month: "long", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });
const count = new Intl.NumberFormat("en");
const dollars = new Intl.NumberFormat("en", { style: "currency", currency: "USD" });

const OPERATIONS: Record<string, string> = {
  search: "Google search",
  embedding: "Knowledge base indexing and search",
  visibility_check: "AI visibility check",
  profile: "Reading your website",
  classification: "Sorting threads",
  scoring: "Scoring threads",
  policy: "Reading subreddit rules",
  drafting: "Writing drafts",
  verification: "Checking drafts",
  visibility: "Suggesting buyer questions",
};

/** Small amounts must not look free, and an unknown cost must not look like zero. */
function costText({ estimated_cost_usd: known, unknown_cost: unknown }: Cost, operations?: number) {
  if (unknown > 0 && known === 0 && (operations === undefined || unknown >= operations)) {
    return "Unknown";
  }
  const text = known > 0 && known < 0.01 ? "under $0.01" : dollars.format(known);
  return unknown > 0 ? `${text} + unknown` : text;
}

export function Usage() {
  const { can } = useOrganization();
  return (
    <>
      {can("manage_limits") ? (
        <div className="flex flex-col gap-6">
          {can("manage_billing") && <PlanCard />}
          <UsageReport />
        </div>
      ) : (
        <EmptyState
          title="You cannot see usage"
          description="Owners and admins can. Ask one of them if you need these numbers."
        />
      )}
    </>
  );
}

function UsageReport() {
  const { id, apiPath } = useOrganization();
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["organizations", id, "usage"],
    queryFn: ({ signal }) => api.get(apiPath("/usage") as `/${string}`, usageSchema, { signal }),
  });
  if (data) return <Report usage={data} />;
  if (error) {
    const known = error instanceof ApiError ? error : null;
    return (
      <Card>
        <ErrorState
          title="Usage could not be loaded"
          titleAs="h2"
          description={known ? describeError(known) : "Something went wrong. Please try again."}
          requestId={known?.requestId}
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      </Card>
    );
  }
  return (
    <Loading label="Loading usage">
      <div className="flex flex-col gap-6">
        <Skeleton className="h-80 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    </Loading>
  );
}

function Report({ usage }: { usage: UsageData }) {
  const resets = longDate.format(new Date(usage.resets_at));
  return (
    <div className="flex flex-col gap-6">
      <Card
        title={`${usage.plan.name} plan`}
        description={`Monthly counts start again on ${resets} (UTC). At a limit, new work is refused and running work finishes.`}
      >
        <ul className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {usage.limits.map((limit) => (
            <LimitItem key={limit.meter} limit={limit} />
          ))}
        </ul>
      </Card>

      <Card title="This month">
        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-small text-muted">Members who used the app</dt>
            <dd className="text-title font-semibold tabular-nums">
              {count.format(usage.active_members)}
            </dd>
          </div>
          <div>
            <dt className="text-small text-muted">Estimated cost of AI and searches</dt>
            <dd className="text-title font-semibold tabular-nums">{costText(usage.total)}</dd>
          </div>
        </dl>
        <p className="text-small text-muted">
          Counts are measured. Costs are estimated from the providers&apos; list prices, and are not
          what you pay for your plan.
          {usage.total.unknown_cost > 0 &&
            ` The cost of ${count.format(usage.total.unknown_cost)} ${usage.total.unknown_cost === 1 ? "operation" : "operations"} is unknown and not included.`}
        </p>
      </Card>

      {usage.by_operation.length === 0 ? (
        <Card>
          <EmptyState
            title="Nothing used yet this month"
            description="Searches, AI work and visibility checks appear here as they happen."
          />
        </Card>
      ) : (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="text-heading font-semibold">By operation</h2>
            <OperationTable rows={usage.by_operation} />
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="text-heading font-semibold">By day</h2>
            <DayTable rows={usage.by_day} />
          </section>
        </>
      )}
    </div>
  );
}

function LimitItem({ limit }: { limit: Limit }) {
  const { meter, label, used, limit: most, monthly } = limit;
  const full = used >= most;
  const near = !full && used >= most * 0.8;
  const text = `${amountOf(meter, used)} of ${amountOf(meter, most)}${monthly ? " this month" : ""}`;
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{label}</span>
        {full && <Badge tone="danger">Limit reached</Badge>}
        {near && <Badge tone="warning">Almost used up</Badge>}
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={most}
        aria-valuenow={Math.min(used, most)}
        aria-valuetext={text}
        className="h-2 overflow-hidden rounded-small bg-pressed"
      >
        <div
          className={clsx("h-full", full ? "bg-danger" : near ? "bg-warning-ink" : "bg-accent")}
          style={{ width: `${most ? Math.min(100, (used / most) * 100) : 100}%` }}
        />
      </div>
      <span className="text-small text-muted tabular-nums">{text}</span>
    </li>
  );
}

function OperationTable({ rows }: { rows: UsageData["by_operation"] }) {
  return (
    <Table label="Usage by operation">
      <TableHead>
        <TableRow>
          <TableHeader>Operation</TableHeader>
          <TableHeader>Model or service</TableHeader>
          <TableHeader className="text-right">Count</TableHeader>
          <TableHeader className="text-right">Failed</TableHeader>
          <TableHeader className="text-right">Tokens in</TableHeader>
          <TableHeader className="text-right">Tokens out</TableHeader>
          <TableHeader className="text-right">Estimated cost</TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row) => {
          const name = row.purpose ?? row.operation;
          return (
            <TableRow key={`${row.operation} ${row.purpose} ${row.model}`}>
              <TableCell>{OPERATIONS[name] ?? name}</TableCell>
              <TableCell className="text-muted">{row.model}</TableCell>
              <TableCell className="text-right">{count.format(row.count)}</TableCell>
              <TableCell className="text-right">{count.format(row.failed)}</TableCell>
              <TableCell className="text-right">{count.format(row.input_tokens)}</TableCell>
              <TableCell className="text-right">{count.format(row.output_tokens)}</TableCell>
              <TableCell className="text-right whitespace-nowrap">
                {costText(row, row.count)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function DayTable({ rows }: { rows: UsageData["by_day"] }) {
  return (
    <Table label="Usage by day">
      <TableHead>
        <TableRow>
          <TableHeader>Day (UTC)</TableHeader>
          <TableHeader className="text-right">Searches</TableHeader>
          <TableHeader className="text-right">AI analyses</TableHeader>
          <TableHeader className="text-right">Drafts</TableHeader>
          <TableHeader className="text-right">Visibility checks</TableHeader>
          <TableHeader className="text-right">Estimated cost</TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.day}>
            <TableCell className="whitespace-nowrap">{shortDate.format(new Date(row.day))}</TableCell>
            <TableCell className="text-right">{count.format(row.searches)}</TableCell>
            <TableCell className="text-right">{count.format(row.ai_analyses)}</TableCell>
            <TableCell className="text-right">{count.format(row.drafts)}</TableCell>
            <TableCell className="text-right">{count.format(row.visibility_checks)}</TableCell>
            <TableCell className="text-right whitespace-nowrap">{costText(row)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
