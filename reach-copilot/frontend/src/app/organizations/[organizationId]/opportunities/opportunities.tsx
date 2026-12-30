"use client";

import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { AddThread } from "@/components/threads/add-thread";
import {
  assignedTo,
  feed,
  intent,
  intentType,
  posted,
  sortBy,
  status,
  worthAnswering,
} from "@/components/threads/thread-filters";
import { NoThreadAccess, ThreadList } from "@/components/threads/thread-list";
import { linkClass } from "@/components/ui/link-class";
import { useSession } from "@/lib/auth/session";
import { useOrganization } from "@/lib/organization";

const mainFilters = [worthAnswering, sortBy("score", "posted", "found", "position")];

export function Opportunities() {
  const { can, pagePath } = useOrganization();
  const { data: me } = useSession();
  return (
    <>
      <PageHeader
        title="Opportunities"
        description="Reddit threads worth answering. The AI estimates each score."
        actions={can("manage_discovery") && <AddThread />}
      />
      {can("view_work") ? (
        <ThreadList
          label="Opportunities"
          mainFilters={mainFilters}
          moreFilters={[status, intent, intentType, feed, posted, ...(me ? [assignedTo(me.id)] : [])]}
          position="latest"
          empty={{
            title: "Nothing to answer yet",
            description: (
              <>
                Threads appear here once a search has found them and the AI has scored them. Searches
                use your{" "}
                <Link href={pagePath("/settings/lists")} className={linkClass}>
                  keywords and competitors
                </Link>
                .
              </>
            ),
          }}
        />
      ) : (
        <NoThreadAccess />
      )}
    </>
  );
}
