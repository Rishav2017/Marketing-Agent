"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { Pager } from "@/components/pager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useAnnounceChange } from "@/lib/announce";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import {
  isUnderWay,
  PASSAGES_PAGE_SIZE,
  sourceSchema,
  usePassages,
  useSourcesAddress,
  type Source,
} from "./knowledge-api";
import { PassageText } from "./passage-text";
import { CATEGORIES, formatSize, KINDS, STATUSES } from "./wording";

export function SourceRow({ source, mayManage }: { source: Source; mayManage: boolean }) {
  const { label, tone } = STATUSES[source.status];
  useAnnounceChange(`${source.name}: ${label}`);
  const facts = [
    KINDS[source.kind],
    source.kind !== "web_page" && CATEGORIES[source.category],
    source.size_bytes !== null && formatSize(source.size_bytes),
    source.last_indexed_at
      ? `Last read on ${formatDate(source.last_indexed_at)}`
      : `Added on ${formatDate(source.created_at)}`,
  ];
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 p-4">
      <div className="flex min-w-0 flex-1 basis-64 flex-col items-start gap-1">
        <h3 className="font-medium wrap-anywhere">{source.name}</h3>
        <SourceLink source={source} />
        <p className="text-small wrap-anywhere text-muted">{facts.filter(Boolean).join(" · ")}</p>
        <Badge tone={tone}>{label}</Badge>
        <Advice source={source} />
      </div>
      <div className="flex flex-wrap gap-2">
        {source.last_indexed_at && <Preview source={source} />}
        {mayManage && !isUnderWay(source) && <ReadAgain source={source} />}
        {mayManage && <Remove source={source} />}
      </div>
    </li>
  );
}

/** The address is outside text, so only ordinary web addresses become links. */
function SourceLink({ source: { url, name } }: { source: Source }) {
  if (!url) return null;
  if (!/^https?:\/\//i.test(url)) return <p className="text-small wrap-anywhere">{url}</p>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={`${linkClass} text-small wrap-anywhere`}
    >
      {url === name ? "Open the page" : url}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function Advice({ source }: { source: Source }) {
  const { error, last_indexed_at: lastReadAt, needs_reindex: isOutdated } = source;
  return (
    <>
      {error && <p className="text-small wrap-anywhere text-danger-ink">{error.message}</p>}
      {source.status !== "ready" && (
        <p className="text-small text-muted">
          {lastReadAt
            ? `Drafts keep using what was read on ${formatDate(lastReadAt)}.`
            : "Drafts cannot use this source yet."}
        </p>
      )}
      {isOutdated && (
        <p className="text-small text-warning-ink">
          The search has been improved since. Drafts cannot find this source until it is read again.
        </p>
      )}
    </>
  );
}

function ReadAgain({ source }: { source: Source }) {
  const { queryKey, path } = useSourcesAddress();
  const queryClient = useQueryClient();
  const toast = useToast();
  const start = useMutation<Source, ApiError>({
    mutationFn: () => api.post(`${path}/${source.id}/reindex`, sourceSchema),
    onError: (error) =>
      toast({
        tone: "error",
        title: "The source could not be read again",
        description: describeError(error),
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [...queryKey, "list"] }),
  });
  const label = source.status === "failed" ? "Try again" : "Read again";
  return (
    <Button
      variant="secondary"
      size="sm"
      aria-label={`${label}: ${source.name}`}
      loading={start.isPending}
      onClick={() => start.mutate()}
    >
      {label}
    </Button>
  );
}

function Remove({ source }: { source: Source }) {
  const { queryKey, path } = useSourcesAddress();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const remove = useMutation<undefined, ApiError>({
    mutationFn: async () => {
      try {
        return await api.delete(`${path}/${source.id}`, z.undefined());
      } catch (error) {
        // Someone else removed it first, which is what was asked for.
        if ((error as ApiError).status === 404) return undefined;
        throw error;
      }
    },
    onSuccess: () => {
      setIsOpen(false);
      toast({ tone: "success", title: "Source removed" });
      return queryClient.invalidateQueries({ queryKey });
    },
  });
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        remove.reset();
      }}
      trigger={
        <Button variant="ghost" size="sm" aria-label={`Remove: ${source.name}`}>
          Remove
        </Button>
      }
      title="Remove this source?"
      description={
        <span className="wrap-anywhere">
          New drafts can no longer use {source.name}. This cannot be undone.
        </span>
      }
      actions={
        <>
          <DialogClose>
            <Button variant="secondary">Keep it</Button>
          </DialogClose>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            Remove source
          </Button>
        </>
      }
    >
      {remove.error && <Notice tone="danger">{describeError(remove.error)}</Notice>}
    </Dialog>
  );
}

function Preview({ source }: { source: Source }) {
  const [isOpen, setIsOpen] = useState(false);
  const [page, setPage] = useState(1);
  const { data, error, isFetching, refetch } = usePassages(source, page, isOpen);
  return (
    <Dialog
      open={isOpen}
      onOpenChange={setIsOpen}
      trigger={
        <Button variant="secondary" size="sm" aria-label={`Preview: ${source.name}`}>
          Preview
        </Button>
      }
      title="What was read"
      description={
        <span className="wrap-anywhere">
          {source.name}, in {source.chunk_count.toLocaleString("en")}{" "}
          {source.chunk_count === 1 ? "passage" : "passages"}. Long texts repeat a little between
          passages.
        </span>
      }
    >
      {data ? (
        <>
          <ol className="flex flex-col divide-y divide-line">
            {data.items.map((passage, index) => (
              <li key={index} className="py-3">
                <PassageText passage={passage} />
              </li>
            ))}
          </ol>
          <Pager
            label="Pages of passages"
            page={page}
            pageSize={PASSAGES_PAGE_SIZE}
            total={data.total}
            onChange={setPage}
          />
        </>
      ) : error ? (
        <ErrorState
          title="The text could not be loaded"
          description={describeError(error as ApiError)}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : (
        <Loading label="Loading the text">
          <Skeleton className="h-40 w-full" />
        </Loading>
      )}
    </Dialog>
  );
}
