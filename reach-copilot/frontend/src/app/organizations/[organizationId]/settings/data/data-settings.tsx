"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useOrganization } from "@/lib/organization";
import { NotAllowed } from "../parts";
import { DeleteDialog } from "./delete-dialog";
import { ExportCard } from "./export-card";

export function DataSettings() {
  const { can } = useOrganization();
  if (!can("export_organization") && !can("delete_organization")) {
    return <NotAllowed who="Exporting and deleting data is for owners." />;
  }
  return (
    <div className="flex flex-col gap-6">
      {can("export_organization") && <ExportCard />}
      {can("delete_organization") && <DeleteCard />}
    </div>
  );
}

function DeleteCard() {
  const { name } = useOrganization();
  const [open, setOpen] = useState(false);
  return (
    <Card title="Delete this organization" description="This cannot be undone.">
      <div className="flex max-w-prose flex-col gap-2 text-muted">
        <p className="wrap-anywhere">
          This deletes {name} for everyone, at once: threads, replies, knowledge, subreddit rules,
          reports, the team and the activity log. Work in progress stops. We tell every member by
          email.
        </p>
        <p>
          People keep their own accounts, which can belong to other organizations too. Deleted data
          is gone from our backups within 30 days.
        </p>
        <p>Export your data first if you may need it later.</p>
      </div>
      <div>
        <Button variant="danger" onClick={() => setOpen(true)}>
          Delete organization
        </Button>
      </div>
      {open && <DeleteDialog onClose={() => setOpen(false)} />}
    </Card>
  );
}
