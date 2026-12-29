"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Notice } from "@/components/ui/notice";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import type { App } from "./data";

const fileSchema = z.object({ text: z.string(), faqs: z.number() });

export function ExportCard({ app, onExported }: { app: App; onExported: () => void }) {
  const { apiPath } = useOrganization();
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const prepare = useMutation({
    mutationFn: () => api.post(apiPath("/subreddit-app/export"), fileSchema),
    onSuccess: () => {
      setCopied(null);
      onExported();
    },
  });

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  }

  const ready = app.enabled && app.approved_faqs > 0;
  return (
    <Card
      title="Move answers to the app"
      description="Reddit does not let the app contact our servers, so a moderator pastes the approved answers into it. Repeat this after every change."
    >
      <p>
        {app.exported_at
          ? `Last prepared on ${new Date(app.exported_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`
          : "Not prepared yet."}
        {app.changed_since_export && (
          <strong className="font-medium"> The approved answers have changed since then.</strong>
        )}
      </p>
      {!ready && (
        <p className="text-muted">
          {app.enabled ? "Approve at least one answer first." : "Turn on the subreddit app first."}
        </p>
      )}
      <div>
        <Button disabled={!ready} loading={prepare.isPending} onClick={() => prepare.mutate()}>
          Prepare answers
        </Button>
      </div>
      {prepare.error instanceof ApiError && (
        <Notice tone="danger">{describeError(prepare.error)}</Notice>
      )}
      {prepare.data && (
        <Dialog
          open
          onOpenChange={(open) => !open && prepare.reset()}
          title="Copy the approved answers"
          description={`In r/${app.subreddit}, choose “FAQ app: load approved answers” and paste this text. Approved answers in it: ${prepare.data.faqs}.`}
          actions={<Button onClick={() => copy(prepare.data.text)}>Copy text</Button>}
        >
          <FormField label="Text for the app">
            <Textarea readOnly rows={8} value={prepare.data.text} />
          </FormField>
          {copied === "yes" && <Notice tone="success">Copied.</Notice>}
          {copied === "failed" && (
            <Notice tone="danger">Your browser did not allow copying. Select the text instead.</Notice>
          )}
        </Dialog>
      )}
    </Card>
  );
}
