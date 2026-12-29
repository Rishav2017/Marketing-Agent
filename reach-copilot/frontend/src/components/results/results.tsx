"use client";

import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { z } from "zod";
import { LoadProblem } from "@/components/load-problem";
import { Pager } from "@/components/pager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { ResultDialog } from "./result-dialog";
import {
  resultsPageSchema,
  useResultsAddress,
  type Metric,
  type Result,
  type ResultsPage,
} from "./results-api";
import { EVIDENCE, formatAmount, formatDay, LABELS, METRICS, SOURCES } from "./wording";

/** The numbers of one published reply, or with null the leads that no reply is credited with. */
export function Results({ publishedReplyId }: { publishedReplyId: string | null }) {
  const { can, pagePath } = useOrganization();
  const { path, queryKey } = useResultsAddress();
  const [page, setPage] = useState(1);
  // "new" while adding one.
  const [editing, setEditing] = useState<Result | "new" | null>(null);
  const canView = can("view_analytics");
  const query = useQuery({
    queryKey: [...queryKey, publishedReplyId, page],
    queryFn: ({ signal }) =>
      api.get(path, resultsPageSchema, {
        query: { published_reply_id: publishedReplyId, page },
        signal,
      }),
    placeholderData: keepPreviousData,
    enabled: canView,
  });
  if (!canView) return null;

  const mayRecord = can("publish_replies");
  const { data } = query;
  // Removing the only number of the last page empties it.
  const lastPage = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : page;
  if (!query.isPlaceholderData && page > lastPage) setPage(lastPage);
  const add = mayRecord && (
    <Button onClick={() => setEditing("new")}>{publishedReplyId ? "Add a number" : "Add leads"}</Button>
  );
  return (
    <Card
      title={publishedReplyId ? "Visits and leads" : "Leads without a known reply"}
      description={
        publishedReplyId
          ? "Numbers you enter or import. We do not track your visitors."
          : "Leads you cannot connect to one reply. They are never credited to any."
      }
      actions={data && data.total > 0 && add}
    >
      {!data && query.error ? (
        <LoadProblem title="The numbers could not be loaded" query={query} />
      ) : !data ? (
        <Loading label="Loading visits and leads">
          <Skeleton className="h-32 w-full" />
        </Loading>
      ) : data.total === 0 ? (
        <EmptyState
          titleAs="h3"
          title={publishedReplyId ? "No visits or leads yet" : "No such leads yet"}
          description={
            publishedReplyId
              ? "Add what your analytics or your customers tell you about this reply."
              : "Add leads here when you do not know which reply brought them."
          }
          action={add}
        />
      ) : (
        <>
          <Totals data={data} credited={publishedReplyId !== null} />
          <ResultTable data={data} mayRecord={mayRecord} onCorrect={setEditing} />
          <Pager
            label="Pages of visits and leads"
            page={data.page}
            pageSize={data.page_size}
            total={data.total}
            onChange={setPage}
          />
        </>
      )}
      <div className="flex flex-col gap-1 text-small text-muted">
        {data?.campaign && (
          <p className="wrap-anywhere">
            Campaign tag of this reply’s link in your analytics:{" "}
            <code className="text-ink select-all">{data.campaign}</code>
          </p>
        )}
        <p>Only numbers are kept here. Do not record names or email addresses of leads.</p>
        {publishedReplyId && mayRecord && (
          <p>
            <Link href={pagePath("/published/results")} className={linkClass}>
              Import a CSV file
            </Link>
          </p>
        )}
      </div>
      {editing && (
        <ResultDialog
          result={editing === "new" ? null : editing}
          publishedReplyId={publishedReplyId}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

function Totals({ data, credited }: { data: ResultsPage; credited: boolean }) {
  const metrics: Metric[] = credited ? ["visits", "leads"] : ["leads"];
  return (
    <div className="flex flex-col gap-2">
      <dl className="flex flex-wrap gap-x-10 gap-y-4">
        {metrics.map((metric) => {
          const totals = data.totals.filter((total) => total.metric === metric);
          return (
            <div key={metric} className="flex flex-col gap-1">
              <dt className="text-muted">{METRICS[metric]}</dt>
              {totals.length === 0 && <dd>None recorded</dd>}
              {totals.map(({ label, amount }) => (
                <dd key={label} className="flex items-center gap-2">
                  <span className="text-heading font-semibold tabular-nums">{formatAmount(amount)}</span>
                  <Badge tone={LABELS[label].tone}>{LABELS[label].name}</Badge>
                </dd>
              ))}
            </div>
          );
        })}
      </dl>
      <p className="text-small text-muted">
        Do not add up numbers with different labels: they can count the same people twice.
      </p>
    </div>
  );
}

function ResultTable({
  data,
  mayRecord,
  onCorrect,
}: {
  data: ResultsPage;
  mayRecord: boolean;
  onCorrect: (result: Result) => void;
}) {
  return (
    <Table label="Recorded visits and leads">
      <TableHead>
        <TableRow>
          <TableHeader>Day</TableHeader>
          <TableHeader>Number</TableHeader>
          <TableHeader>How you know</TableHeader>
          <TableHeader>Entered</TableHeader>
          {mayRecord && <TableHeader>Change</TableHeader>}
        </TableRow>
      </TableHead>
      <TableBody>
        {data.items.map((result) => (
          <TableRow key={result.id}>
            <TableCell className="whitespace-nowrap">{formatDay(result.happened_on)}</TableCell>
            <TableCell className="whitespace-nowrap">
              {formatAmount(result.amount)} {METRICS[result.metric].toLowerCase()}
            </TableCell>
            <TableCell>
              <span className="flex min-w-48 flex-col items-start gap-1">
                <Badge tone={LABELS[result.label].tone}>{LABELS[result.label].name}</Badge>
                {EVIDENCE[result.evidence]}
              </span>
            </TableCell>
            <TableCell className="whitespace-nowrap">{SOURCES[result.source]}</TableCell>
            {mayRecord && (
              <TableCell>
                <span className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={`Correct ${nameOf(result)}`}
                    onClick={() => onCorrect(result)}
                  >
                    Correct
                  </Button>
                  <RemoveButton result={result} />
                </span>
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function nameOf({ metric, happened_on: day, evidence }: Result) {
  return `${METRICS[metric].toLowerCase()} of ${formatDay(day)}, ${EVIDENCE[evidence]}`;
}

function RemoveButton({ result }: { result: Result }) {
  const { path, refresh } = useResultsAddress();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: () => api.delete(`${path}/${result.id}`, z.undefined()),
    onSuccess: () => toast({ tone: "success", title: "Number removed" }),
    onError: (error) =>
      toast({
        tone: "error",
        title: "The number was not removed",
        description: error instanceof ApiError ? describeError(error) : undefined,
      }),
    // Also after a failure, because someone else may have removed it.
    onSettled: refresh,
  });
  return (
    <Dialog
      trigger={
        <Button
          size="sm"
          variant="secondary"
          loading={remove.isPending}
          aria-label={`Remove ${nameOf(result)}`}
        >
          Remove
        </Button>
      }
      title="Remove this number?"
      description={`${formatAmount(result.amount)} ${METRICS[result.metric].toLowerCase()} on ${formatDay(result.happened_on)}. The activity log keeps a record of it.`}
      actions={
        <>
          <DialogClose>
            <Button variant="secondary">Keep it</Button>
          </DialogClose>
          <DialogClose>
            <Button variant="danger" onClick={() => remove.mutate()}>
              Remove
            </Button>
          </DialogClose>
        </>
      }
    />
  );
}
