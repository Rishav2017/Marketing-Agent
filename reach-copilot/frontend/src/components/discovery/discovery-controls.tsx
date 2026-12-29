"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect } from "react";
import { Attention } from "@/components/attention";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { useAnnounceChange } from "@/lib/announce";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatMoment } from "@/lib/format-date";
import { jobRunSchema, useJobRun, type JobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";
import {
  discoverySchema,
  useDiscovery,
  useDiscoveryKey,
  type Discovery,
  type ScanKind,
} from "./discovery-api";

const scans = {
  ranking: {
    title: "Ranking scan",
    description: "Looks up your searches on Google every Monday.",
  },
  fresh: {
    title: "Fresh scan",
    description: "Looks for conversations of the past day and week, every day.",
  },
};

/**
 * The state of one kind of scan, with buttons for those who may use them. When a scan ends,
 * everything shown about the organization is loaded again, so lists on the page need no code.
 */
export function DiscoveryControls({ kind }: { kind: ScanKind }) {
  const { can } = useOrganization();
  const discovery = useDiscovery();
  if (!can("view_work")) return null;

  if (discovery.data) return <Controls kind={kind} discovery={discovery.data} />;
  return (
    <Card title={scans[kind].title}>
      {discovery.isPending ? (
        <Loading label="Loading the state of the scan">
          <Skeleton className="h-10 w-full" />
        </Loading>
      ) : (
        <ErrorState
          title="The state of the scan could not be loaded"
          description={describeError(discovery.error as ApiError)}
          requestId={(discovery.error as ApiError).requestId}
          onRetry={() => void discovery.refetch()}
          retrying={discovery.isFetching}
        />
      )}
    </Card>
  );
}

function Controls({ kind, discovery }: { kind: ScanKind; discovery: Discovery }) {
  const { id, can, pagePath } = useOrganization();
  const client = useQueryClient();
  const { paused } = discovery;
  const searches =
    discovery.searches + (kind === "fresh" ? discovery.subreddit_searches.length : 0);
  const {
    can_search: canSearch,
    last_scan_at: lastScanAt,
    running,
    last_run: lastRun,
  } = discovery[kind];
  const { run: followed } = useJobRun(id, running?.id ?? null);
  const isOver = followed?.status === "succeeded" || followed?.status === "failed";
  const current = running && !isOver ? (followed ?? running) : null;
  const failure = isOver ? followed.error : lastRun?.error;
  const { title } = scans[kind];
  useAnnounceChange(
    current ? `${title} running` : failure ? `${title} stopped early` : `${title} finished`,
  );

  useEffect(() => {
    if (isOver) void client.invalidateQueries({ queryKey: ["organizations", id] });
  }, [isOver, client, id]);

  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          {scans[kind].title}
          {current ? (
            <Badge tone="accent">Scanning</Badge>
          ) : (
            paused && <Badge tone="warning">Paused</Badge>
          )}
        </span>
      }
      description={scans[kind].description}
    >
      <p>{lastScanAt ? `Last scan: ${formatMoment(lastScanAt)}` : "No scan has finished yet."}</p>
      {current && <Progress run={current} />}
      {!current && failure && (
        <Attention>{`The last scan stopped early. ${failure.message}`}</Attention>
      )}
      {paused && (
        <p className="text-muted">
          {current
            ? "Discovery is paused. This scan still finishes, and no new one starts."
            : "Discovery is paused, so no scan starts until it is resumed."}
        </p>
      )}
      {!canSearch &&
        (kind === "ranking" ? (
          <p className="text-muted">
            Rankings need Google search, and it is not set up. Fresh scans work without it.
          </p>
        ) : (
          <p className="text-muted">
            Nothing is connected that can find threads.{" "}
            {can("manage_integrations") ? (
              <Link href={pagePath("/integrations")} className={linkClass}>
                Connect a research tool
              </Link>
            ) : (
              "Ask an owner or admin to connect a research tool."
            )}
          </p>
        ))}
      {searches === 0 && (
        <p className="text-muted">
          There is nothing to search for yet.{" "}
          <Link href={pagePath("/settings/searches")} className={linkClass}>
            {can("manage_discovery") ? "Add searches" : "See the searches"}
          </Link>
        </p>
      )}
      {can("manage_discovery") && (
        <Buttons
          kind={kind}
          paused={paused}
          canScan={canSearch && !paused && !current && searches > 0}
        />
      )}
    </Card>
  );
}

function Progress({ run: { status, done, total } }: { run: JobRun }) {
  const known = done !== null && total !== null && total > 0;
  const words =
    status === "queued"
      ? "Waiting to start"
      : !known
        ? "Searching"
        : done < total
          ? `Searched ${done} of ${total}`
          : "Rating what was found";
  return (
    <div className="flex flex-col gap-1.5">
      <div
        role="progressbar"
        aria-label="Progress of the scan"
        {...(known && { "aria-valuenow": done, "aria-valuemax": total })}
        className="h-1.5 overflow-hidden rounded-small bg-pressed"
      >
        {known && (
          <div
            className="h-full bg-accent transition-[width]"
            style={{ width: `${(100 * done) / total}%` }}
          />
        )}
      </div>
      <p className="text-small text-muted">{words}</p>
    </div>
  );
}

function Buttons({ kind, paused, canScan }: { kind: ScanKind; paused: boolean; canScan: boolean }) {
  const { apiPath } = useOrganization();
  const client = useQueryClient();
  const queryKey = useDiscoveryKey();
  const toast = useToast();

  const scan = useMutation<JobRun, ApiError>({
    mutationFn: () => api.post(apiPath(`/discovery/scans/${kind}`), jobRunSchema),
    onSuccess: async (run) => {
      // An answer still on its way is older than this and must not replace it.
      await client.cancelQueries({ queryKey });
      client.setQueryData<Discovery>(
        queryKey,
        (old) => old && { ...old, [kind]: { ...old[kind], running: run } },
      );
    },
    onError: (error) => {
      toast({
        tone: "error",
        title: "The scan did not start",
        description: describeError(error),
      });
      // Someone else may have paused discovery or started a scan.
      return client.invalidateQueries({ queryKey });
    },
  });
  const pause = useMutation<Discovery, ApiError>({
    mutationFn: () => api.patch(apiPath("/discovery"), discoverySchema, { paused: !paused }),
    onSuccess: async (discovery) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, discovery);
      toast({
        tone: "success",
        title: discovery.paused ? "Discovery paused" : "Discovery resumed",
        description: discovery.paused
          ? "No ranking or fresh scan starts until you resume it."
          : "Ranking and fresh scans run on schedule again.",
      });
    },
    onError: (error) =>
      toast({
        tone: "error",
        title: "Nothing was changed",
        description: describeError(error),
      }),
  });

  return (
    <div className="flex flex-wrap gap-2">
      <Button disabled={!canScan} loading={scan.isPending} onClick={() => scan.mutate()}>
        Scan now
      </Button>
      <Button variant="secondary" loading={pause.isPending} onClick={() => pause.mutate()}>
        {paused ? "Resume discovery" : "Pause discovery"}
      </Button>
    </div>
  );
}
