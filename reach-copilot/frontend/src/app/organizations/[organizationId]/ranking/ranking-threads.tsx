"use client";

import { DiscoveryControls } from "@/components/discovery/discovery-controls";
import { PageHeader } from "@/components/page-header";
import { intent, intentType, posted, sortBy, status, topTen } from "@/components/threads/thread-filters";
import { NoThreadAccess, ThreadList } from "@/components/threads/thread-list";
import { useOrganization } from "@/lib/organization";

const only = { feed: "ranking" };
const mainFilters = [topTen, sortBy("position", "score", "posted", "found")];
const moreFilters = [status, intent, intentType, posted];

export function RankingThreads() {
  const { can } = useOrganization();
  return (
    <>
      <PageHeader
        title="Ranking threads"
        description="Reddit threads that searches have shown on Google’s first page. Positions are measured in the United States, in English."
      />
      {can("view_work") ? (
        <div className="flex flex-col gap-6">
          <DiscoveryControls kind="ranking" />
          <ThreadList
            label="Ranking threads"
            only={only}
            mainFilters={mainFilters}
            moreFilters={moreFilters}
            position="history"
            empty={{
              title: "No ranking threads yet",
              description: "They appear here after a ranking scan finds some on Google’s first page.",
            }}
          />
        </div>
      ) : (
        <NoThreadAccess />
      )}
    </>
  );
}
