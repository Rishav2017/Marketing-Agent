"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { formatMoment } from "../dates";
import { LoadError, LoadingRows, NotAllowed } from "../parts";
import { actionOptions, describeEntry, entrySchema } from "./describe-entry";

const PAGE_SIZE = 25;
const ALL = "all";

const auditPage = z.object({ entries: z.array(entrySchema), next_cursor: z.string().nullable() });

export function Activity() {
  const { can } = useOrganization();
  return can("manage_settings") ? (
    <Entries />
  ) : (
    <NotAllowed who="Only owners and admins see the activity." />
  );
}

function Entries() {
  const { id, apiPath } = useOrganization();
  const [action, setAction] = useState(ALL);
  const log = useInfiniteQuery({
    queryKey: ["organizations", id, "audit-log", action],
    queryFn: ({ signal, pageParam }) =>
      api.get(apiPath("/audit-log"), auditPage, {
        signal,
        query: { action: action === ALL ? null : action, cursor: pageParam, limit: PAGE_SIZE },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    staleTime: 0, // Show what was just done in another section.
  });
  const entries = log.data?.pages.flatMap((page) => page.entries) ?? [];

  return (
    <Card
      title="Activity"
      description="Important changes, newest first. Nobody can edit or delete these entries."
    >
      <div className="sm:max-w-72">
        <FormField label="Show">
          <Select
            options={[{ value: ALL, label: "Everything" }, ...actionOptions]}
            value={action}
            onValueChange={setAction}
          />
        </FormField>
      </div>
      {log.isPending ? (
        <LoadingRows label="Loading activity" />
      ) : log.isLoadingError ? (
        <LoadError title="The activity could not be loaded" query={log} />
      ) : entries.length === 0 ? (
        <EmptyState
          title="Nothing here yet"
          description="Changes to your team, posting identities and rules appear here."
        />
      ) : (
        <>
          <ol aria-label="Activity" className="flex flex-col">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-col gap-0.5 border-t border-line py-3 first:border-t-0"
              >
                <p className="wrap-anywhere">{describeEntry(entry)}</p>
                <p className="text-small wrap-anywhere text-muted">
                  {entry.actor_email ?? "Reach Copilot"},{" "}
                  <time dateTime={entry.created_at}>{formatMoment(entry.created_at)}</time>
                </p>
              </li>
            ))}
          </ol>
          {log.isFetchNextPageError && (
            <Notice tone="danger">Older entries could not be loaded. Please try again.</Notice>
          )}
          {log.hasNextPage && (
            <div>
              <Button
                variant="secondary"
                loading={log.isFetchingNextPage}
                onClick={() => void log.fetchNextPage()}
              >
                Show older
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
