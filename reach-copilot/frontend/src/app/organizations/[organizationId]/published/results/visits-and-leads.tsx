"use client";

import { PageHeader } from "@/components/page-header";
import { Results } from "@/components/results/results";
import { Breadcrumbs } from "@/components/shell/breadcrumbs";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { useOrganization } from "@/lib/organization";
import { ImportFile } from "./import-file";

export function VisitsAndLeads() {
  const { can, pagePath } = useOrganization();
  return (
    <>
      <Breadcrumbs
        parents={[{ label: "Published Replies", href: pagePath("/published") }]}
        current="Visits and leads"
      />
      <PageHeader
        title="Visits and leads"
        description="Bring in numbers from your own analytics and customer records."
      />
      <div className="flex flex-col gap-6">
        {can("publish_replies") && <ImportFile />}
        {can("view_analytics") ? (
          <Results publishedReplyId={null} />
        ) : (
          <Card>
            <EmptyState
              title="You cannot see visits and leads"
              description="Ask an owner or an admin for a role that may."
            />
          </Card>
        )}
      </div>
    </>
  );
}
