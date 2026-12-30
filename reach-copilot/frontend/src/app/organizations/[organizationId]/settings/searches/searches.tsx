"use client";

import Link from "next/link";
import { useDiscovery, type Discovery } from "@/components/discovery/discovery-api";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { useOrganization } from "@/lib/organization";
import { formatDay } from "../dates";
import { ItemList } from "../lists/item-list";
import { LoadError, LoadingRows, NotAllowed } from "../parts";
import { ScoringWeights } from "./scoring-weights";

export function Searches() {
  const { can } = useOrganization();
  if (!can("view_work")) return <NotAllowed who="Analysts see results only." />;
  return (
    <div className="flex flex-col gap-6">
      <Usage />
      <ItemList list="search-queries" />
      <InSubreddits />
      <div id="scoring" className="scroll-mt-20">
        <ScoringWeights />
      </div>
    </div>
  );
}

function Usage() {
  const discovery = useDiscovery();
  return (
    <Card title="Google searches this month">
      {discovery.data ? (
        <Numbers {...discovery.data.budget} />
      ) : discovery.isPending ? (
        <LoadingRows label="Loading the searches left" />
      ) : (
        <LoadError title="The searches left could not be loaded" query={discovery} />
      )}
    </Card>
  );
}

function InSubreddits() {
  const discovery = useDiscovery();
  const { pagePath } = useOrganization();
  const searches = discovery.data?.subreddit_searches;
  return (
    <Card
      title="Searches inside your subreddits"
      description="Once a week, a fresh scan looks in each active subreddit for new threads about your oldest keywords, up to eight."
    >
      {!searches ? (
        discovery.isPending ? (
          <LoadingRows label="Loading the searches inside your subreddits" />
        ) : (
          <LoadError title="These searches could not be loaded" query={discovery} />
        )
      ) : searches.length === 0 ? (
        <p className="text-muted">None. They need an active subreddit and an active keyword.</p>
      ) : (
        <>
          <p>{searches.length === 1 ? "1 search a week" : `${searches.length} searches a week`}</p>
          <ul aria-label="Searches inside your subreddits" className="flex flex-col">
            {searches.map(({ subreddit, query }) => (
              <li key={subreddit} className="border-t border-line py-2.5 first:border-t-0">
                <p className="font-medium wrap-anywhere">r/{subreddit}</p>
                <p className="text-small wrap-anywhere text-muted">{query}</p>
              </li>
            ))}
          </ul>
        </>
      )}
      <Link href={pagePath("/settings/lists?list=subreddits")} className={`${linkClass} self-start`}>
        See your subreddits
      </Link>
    </Card>
  );
}

function Numbers({ monthly, left, kept_for_ranking: kept, resets_at: resetsAt }: Discovery["budget"]) {
  const number = (value: number) => value.toLocaleString("en");
  return (
    <div className="flex flex-col gap-1">
      <p>
        {left === null
          ? "The searches left cannot be counted at the moment."
          : `${number(left)} of ${number(monthly)} left until ${formatDay(resetsAt)}.`}
      </p>
      {kept > 0 && (
        <p className="text-muted">
          Fresh scans leave {number(kept)} of them for this month’s weekly ranking scans.
        </p>
      )}
    </div>
  );
}
