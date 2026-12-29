"use client";

import { useState } from "react";
import { Pager } from "@/components/pager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useVersion, useVersions, VERSIONS_PAGE_SIZE } from "../policy-api";
import { CHOICES } from "../wording";
import { PolicyDetails } from "./policy-details";
import { RulesText } from "./rules-text";

export function VersionHistory({ subreddit }: { subreddit: string }) {
  const [page, setPage] = useState(1);
  const { data, error, isFetching, refetch } = useVersions(subreddit, page);
  return (
    <Card title="Version history" description="Every policy that was confirmed, newest first.">
      {data ? (
        data.total === 0 ? (
          <p className="text-muted">No policy has been confirmed yet.</p>
        ) : (
          <>
            <ul className="flex flex-col divide-y divide-line">
              {data.items.map(({ version, outcome, confirmed_by: person, last_reviewed_at: at }) => (
                <li key={version} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <div className="flex min-w-0 flex-1 basis-52 flex-col items-start gap-1">
                    <span className="font-medium">Version {version}</span>
                    <span className="text-small wrap-anywhere text-muted">
                      {formatDate(at)} by {person ?? "a deleted account"}
                    </span>
                  </div>
                  <Badge tone={CHOICES.outcome[outcome].tone}>{CHOICES.outcome[outcome].label}</Badge>
                  <VersionDialog subreddit={subreddit} version={version} />
                </li>
              ))}
            </ul>
            <Pager
              label="Pages of versions"
              page={page}
              pageSize={VERSIONS_PAGE_SIZE}
              total={data.total}
              onChange={setPage}
            />
          </>
        )
      ) : error ? (
        <ErrorState
          title="The history could not be loaded"
          description={describeError(error as ApiError)}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : (
        <Loading label="Loading the history">
          <Skeleton className="h-12 w-full" />
        </Loading>
      )}
    </Card>
  );
}

function VersionDialog({ subreddit, version }: { subreddit: string; version: number }) {
  const [open, setOpen] = useState(false);
  const { data, error, isFetching, refetch } = useVersion(subreddit, version, open);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="secondary" size="sm" aria-label={`View version ${version}`}>
          View
        </Button>
      }
      title={`Version ${version}`}
      description={`The policy of r/${subreddit} as it was confirmed.`}
    >
      {data ? (
        <>
          <PolicyDetails policy={data.policy} notes={data.notes} />
          <h3 className="font-medium">Rules it was read from</h3>
          <RulesText text={data.rules_text} className="max-h-80 shrink-0" />
        </>
      ) : error ? (
        <ErrorState
          title="This version could not be loaded"
          description={describeError(error as ApiError)}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      ) : (
        <Loading label="Loading the version">
          <Skeleton className="h-40 w-full" />
        </Loading>
      )}
    </Dialog>
  );
}
