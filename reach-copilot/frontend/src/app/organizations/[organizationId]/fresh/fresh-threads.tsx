"use client";

import { DiscoveryControls } from "@/components/discovery/discovery-controls";
import { PageHeader } from "@/components/page-header";
import { freshness, intent, intentType, sortBy, status } from "@/components/threads/thread-filters";
import { NoThreadAccess, ThreadList } from "@/components/threads/thread-list";
import { useOrganization } from "@/lib/organization";

const only = { feed: "fresh" };
const mainFilters = [freshness, sortBy("posted", "score", "found")];
const moreFilters = [status, intent, intentType];

/** Places among recent results are not Google positions, so this page shows no positions. */
export function FreshThreads() {
  const { can } = useOrganization();
  return (
    <>
      <PageHeader
        title="Fresh threads"
        description="Recent threads from your searches. Google’s dates are approximate. Threads without a date are listed under Any time."
      />
      {can("view_work") ? (
        <div className="flex flex-col gap-6">
          <DiscoveryControls kind="fresh" />
          <ThreadList
            label="Fresh threads"
            only={only}
            mainFilters={mainFilters}
            moreFilters={moreFilters}
            position="none"
            empty={{
              title: "No fresh threads from the past week",
              description: "They appear here after a fresh scan. Choose Any time to see older ones.",
            }}
          />
        </div>
      ) : (
        <NoThreadAccess />
      )}
    </>
  );
}
