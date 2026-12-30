"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Star } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { z } from "zod";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { Pager } from "@/components/pager";
import { Breadcrumbs } from "@/components/shell/breadcrumbs";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { NoAccess } from "../../replies/no-access";
import { replyTitle } from "../wording";

const PAGE_SIZE = 25;

const exampleSchema = z.object({
  id: z.string(),
  thread_title: z.string().nullable(),
  community: z.string().nullable(),
  text: z.string().nullable(),
  poster_name: z.string(),
  published_at: z.string(),
  status_checked_at: z.string().nullable(),
  upvotes: z.number().nullable(),
  upvotes_checked_at: z.string().nullable(),
  example_since: z.string().nullable(),
  why_not: z.string().nullable(),
  in_use: z.boolean(),
});
const pageSchema = z.object({
  rule: z.string(),
  max_in_use: z.number(),
  items: z.array(exampleSchema),
  total: z.number(),
});
type Example = z.infer<typeof exampleSchema>;

export function StyleExamples() {
  const { can, pagePath } = useOrganization();
  return (
    <>
      <Breadcrumbs
        parents={[{ label: "Published Replies", href: pagePath("/published") }]}
        current="Style examples"
      />
      <PageHeader
        title="Style examples"
        description="Replies that did well can show the AI how your team writes. It learns tone and length from them, never facts."
      />
      {can("view_work") ? <Examples /> : <NoAccess />}
    </>
  );
}

/** Under the published replies, so that a new check there also reloads this. */
function useExamplesAddress() {
  const { id, apiPath } = useOrganization();
  return {
    queryKey: ["organizations", id, "published-replies", "style-examples"] as const,
    path: apiPath("/style-examples") as `/${string}`,
  };
}

function Examples() {
  const { can } = useOrganization();
  const { queryKey, path } = useExamplesAddress();
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: [...queryKey, page],
    queryFn: ({ signal }) =>
      api.get(path, pageSchema, { signal, query: { page, page_size: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  });
  const { data } = query;
  if (!data) {
    if (query.error) return <LoadProblem title="The examples could not be loaded" query={query} />;
    return (
      <Loading label="Loading style examples">
        <div className="flex flex-col gap-4">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      </Loading>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <Card title="Which replies appear here">
        <p>{data.rule}</p>
        <p className="text-muted">
          The AI gets only replies that {can("approve_drafts") ? "you or another reviewer" : "a reviewer"}{" "}
          switched on, and of those the {data.max_in_use} with the most upvotes.
        </p>
      </Card>
      {data.items.length === 0 && page === 1 ? (
        <EmptyState
          icon={<Star aria-hidden />}
          title="No reply can be an example yet"
          description="Replies appear here when their publishers record enough upvotes on the page of a published reply."
        />
      ) : (
        <ul className="flex flex-col gap-4">
          {data.items.map((example) => (
            <li key={example.id}>
              <ExampleCard example={example} maxInUse={data.max_in_use} />
            </li>
          ))}
        </ul>
      )}
      <Pager
        label="Pages of style examples"
        page={page}
        pageSize={PAGE_SIZE}
        total={data.total}
        onChange={setPage}
      />
    </div>
  );
}

function ExampleCard({ example, maxInUse }: { example: Example; maxInUse: number }) {
  const { can, pagePath } = useOrganization();
  const isOn = example.example_since !== null;
  const title = replyTitle(example);
  const facts = [
    example.community && `r/${example.community}`,
    `Posted by ${example.poster_name} on ${formatDate(example.published_at)}`,
    example.upvotes_checked_at &&
      `${example.upvotes} upvotes, seen on ${formatDate(example.upvotes_checked_at)}`,
  ];
  return (
    <Card
      title={
        <Link href={pagePath(`/published/${example.id}`)} className={`${linkClass} wrap-anywhere`}>
          {title}
        </Link>
      }
      description={facts.filter(Boolean).join(" · ")}
      actions={
        <Badge tone={example.in_use ? "success" : isOn ? "warning" : "neutral"}>
          {example.in_use ? "Used by the AI" : isOn ? "On, not used now" : "Off"}
        </Badge>
      }
    >
      <p className="max-w-prose whitespace-pre-wrap wrap-anywhere">
        {example.text ?? "The text was deleted."}
      </p>
      {isOn && !example.in_use && (
        <p className="text-muted">
          {example.why_not ?? `The AI gets only ${maxInUse} examples, and others that are on come first.`}
        </p>
      )}
      {can("approve_drafts") && <Switch example={example} title={title} />}
    </Card>
  );
}

function Switch({ example, title }: { example: Example; title: string }) {
  const { queryKey, path } = useExamplesAddress();
  const queryClient = useQueryClient();
  const toast = useToast();
  const change = useMutation<Example, ApiError, boolean>({
    mutationFn: (on) => api.put(`${path}/${example.id}`, exampleSchema, { on }),
    onSuccess: async (_, on) => {
      await queryClient.invalidateQueries({ queryKey });
      toast({
        tone: "success",
        title: on ? "Switched on as a style example" : "No longer a style example",
        description: "This counts for drafts written from now on.",
      });
    },
  });
  return (
    <Checkbox
      label={
        <>
          Use as a style example<span className="sr-only">: {title}</span>
        </>
      }
      checked={change.isPending ? change.variables : example.example_since !== null}
      disabled={change.isPending}
      onCheckedChange={(on) => change.mutate(on)}
      error={change.error ? describeError(change.error) : undefined}
    />
  );
}
