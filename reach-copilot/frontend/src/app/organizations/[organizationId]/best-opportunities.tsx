import Link from "next/link";
import { LoadProblem } from "@/components/load-problem";
import { INTENT_TYPES, threadTitle } from "@/components/threads/wording";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { formatAge } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import type { Opportunity, Overview, OverviewQuery } from "./overview-api";

export function BestOpportunities({
  opportunities,
  query,
}: {
  opportunities: Overview["opportunities"];
  query: OverviewQuery;
}) {
  const { pagePath } = useOrganization();
  return (
    <Card
      title="Best new opportunities"
      description="Found in the past 30 days, and nobody has started a reply. The AI estimates each score."
    >
      {!opportunities ? (
        <LoadProblem title="The opportunities could not be loaded" query={query} />
      ) : opportunities.items.length === 0 ? (
        <p className="text-muted">
          None right now. New ones appear after a scan.{" "}
          <Link href={pagePath("/opportunities")} className={linkClass}>
            See all opportunities
          </Link>
        </p>
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-line">
            {opportunities.items.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ul>
          <Link href={pagePath("/opportunities")} className={`${linkClass} self-start`}>
            {opportunities.total > opportunities.items.length
              ? `See these and ${opportunities.total - opportunities.items.length} more`
              : "See all opportunities"}
          </Link>
        </>
      )}
    </Card>
  );
}

function Row({ item }: { item: Opportunity }) {
  const { pagePath } = useOrganization();
  const facts = [
    item.community && `r/${item.community}`,
    item.posted_at ? `Posted ${formatAge(item.posted_at)}` : `Found ${formatAge(item.first_seen_at)}`,
    item.google_position && `Google position ${item.google_position}`,
  ];
  return (
    <li className="flex flex-col items-start gap-1.5 py-4 first:pt-0 last:pb-0">
      <h3 className="font-medium">
        <Link href={pagePath(`/opportunities/${item.id}`)} className={`${linkClass} wrap-anywhere`}>
          {threadTitle(item)}
        </Link>
      </h3>
      <p className="text-small wrap-anywhere text-muted">{facts.filter(Boolean).join(" · ")}</p>
      {item.reason && <p className="text-small wrap-anywhere">{item.reason}</p>}
      <div className="flex flex-wrap gap-1.5">
        <Badge tone="accent">Score {item.score_total} of 100</Badge>
        <Badge>{(INTENT_TYPES as Record<string, string>)[item.intent_type] ?? item.intent_type}</Badge>
      </div>
    </li>
  );
}
