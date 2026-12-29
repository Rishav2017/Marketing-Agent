import Link from "next/link";
import type { ReactNode } from "react";
import { LoadProblem } from "@/components/load-problem";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { formatAge } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { describeNotification } from "./notifications/kinds";
import type { Overview, OverviewQuery } from "./overview-api";
import { describeEntry } from "./settings/activity/describe-entry";

/** What people did, or for those who may not see that, what they were told. */
export function RecentActivity({ overview, query }: { overview: Overview; query: OverviewQuery }) {
  const { pagePath } = useOrganization();
  const { activity, notifications } = overview;
  const failed = !activity && !notifications;
  const isEmpty = (activity ?? notifications)?.length === 0;
  return (
    <Card title="Recent activity">
      {failed && (
        <LoadProblem title="The activity could not be loaded" query={query} />
      )}
      {isEmpty && <p className="text-muted">Nothing has happened yet.</p>}
      {!failed && !isEmpty && (
        <>
          <ol className="flex flex-col gap-3">
            {activity?.map((entry) => (
              <Line key={entry.id} at={entry.created_at} who={entry.actor_email ?? "Reach Copilot"}>
                {describeEntry(entry)}
              </Line>
            ))}
            {notifications?.map(({ id, kind, payload, created_at: createdAt }) => {
              const { text, path } = describeNotification(kind, payload);
              return (
                <Line key={id} at={createdAt}>
                  {path ? (
                    <Link href={pagePath(path)} className={linkClass}>
                      {text}
                    </Link>
                  ) : (
                    text
                  )}
                </Line>
              );
            })}
          </ol>
          <Link
            href={pagePath(activity ? "/settings/activity" : "/notifications")}
            className={`${linkClass} self-start`}
          >
            {activity ? "See all activity" : "See all notifications"}
          </Link>
        </>
      )}
    </Card>
  );
}

function Line({ at, who, children }: { at: string; who?: string; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-0.5">
      <p className="wrap-anywhere">{children}</p>
      <p className="text-small wrap-anywhere text-muted">
        {who && `${who}, `}
        <time dateTime={at}>{formatAge(at)}</time>
      </p>
    </li>
  );
}
