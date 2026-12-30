"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { LoadProblem } from "@/components/load-problem";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";

const offerSchema = z.object({
  allowed: z.boolean(),
  reason: z.string().nullable(),
  conditions: z.array(z.string()),
  website: z.string().nullable(),
  campaign: z.string(),
});
const linkSchema = z.object({ url: z.string() });

/**
 * Builds a link to the organization's own site that names this thread's reply. Show it only where
 * the policy allows links and naming the product; the backend checks that again.
 */
export function TaggedLink({ threadId }: { threadId: string }) {
  const { id, can, apiPath } = useOrganization();
  const path = apiPath(`/threads/${threadId}/tagged-link`);
  const canWrite = can("edit_drafts");
  const [page, setPage] = useState("");
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const offer = useQuery({
    queryKey: ["organizations", id, "tagged-link", threadId],
    queryFn: ({ signal }) => api.get(path, offerSchema, { signal }),
    enabled: canWrite,
  });
  const build = useMutation<z.infer<typeof linkSchema>, ApiError, string>({
    mutationFn: (pageUrl) => api.post(path, linkSchema, { page_url: pageUrl }),
    onSuccess: () => setCopied(null),
  });
  if (!canWrite) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!build.isPending) build.mutate(page);
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <Card
      title="Link to your site"
      description="Tags in the link name this reply, never a person. Your own analytics counts the visits, with the consent it asks for. We do not track anyone."
    >
      {!offer.data && offer.error ? (
        <LoadProblem title="This could not be loaded" query={offer} />
      ) : !offer.data ? (
        <Loading label="Loading the link builder">
          <Skeleton className="h-control w-full" />
        </Loading>
      ) : !offer.data.allowed ? (
        <p className="text-muted">{offer.data.reason}</p>
      ) : (
        <>
          {offer.data.conditions.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="font-medium">What this community asks of links</h3>
              <ul className="flex list-disc flex-col gap-1 pl-5 wrap-anywhere">
                {offer.data.conditions.map((condition) => (
                  <li key={condition}>{condition}</li>
                ))}
              </ul>
            </div>
          )}
          <form noValidate className="flex flex-col items-start gap-4" onSubmit={submit}>
            <div className="w-full max-w-form">
              <FormField
                label="Page to link to"
                hint={`A page on ${offer.data.website}`}
                error={build.error ? describeError(build.error) : undefined}
              >
                <Input
                  inputMode="url"
                  autoComplete="off"
                  value={page}
                  onChange={(event) => {
                    setPage(event.target.value);
                    // The old link would no longer fit the page.
                    build.reset();
                  }}
                />
              </FormField>
            </div>
            <Button type="submit" variant="secondary" disabled={!page.trim()} loading={build.isPending}>
              Make the link
            </Button>
          </form>
          {build.data && (
            <div className="flex flex-col items-start gap-2">
              <p className="wrap-anywhere select-all">{build.data.url}</p>
              <Button size="sm" onClick={() => void copy(build.data.url)}>
                Copy link
              </Button>
              {copied === "yes" && (
                <Notice tone="success">Copied. Put it in your draft where it helps the reader.</Notice>
              )}
              {copied === "failed" && (
                <Notice tone="danger">Your browser did not allow copying. Select the link instead.</Notice>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
