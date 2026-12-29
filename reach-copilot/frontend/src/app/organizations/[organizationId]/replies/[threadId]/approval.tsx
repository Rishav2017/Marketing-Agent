import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Attention } from "@/components/attention";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Notice } from "@/components/ui/notice";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import {
  useReplyAddress,
  workflowSchema,
  type Draft,
  type Reply,
  type Workflow,
} from "../reply-api";
import { KIND_WORDS } from "../wording";
import { PublishPanel } from "./publish-panel";

/** The limit in replies/workflow_router.py. */
const MAX_COMMENT = 2_000;

/** One step of the workflow. Each answers with the new state of the whole workflow. */
function useStep(threadId: string, done: string) {
  const { reply, queryKey, refresh } = useReplyAddress(threadId);
  const queryClient = useQueryClient();
  const toast = useToast();
  return useMutation<Workflow, ApiError, { path: `/${string}`; body?: unknown }>({
    mutationFn: ({ path, body }) => api.post(`${reply}${path}`, workflowSchema, body),
    onSuccess: async (workflow) => {
      await queryClient.cancelQueries({ queryKey: [...queryKey, "workflow"] });
      queryClient.setQueryData([...queryKey, "workflow"], workflow);
      toast({ tone: "success", title: done });
    },
    // After a refusal the page is probably out of date.
    onSettled: refresh,
  });
}

interface SubmitDraftProps {
  threadId: string;
  draft: Draft;
  label: string;
  /** Why it cannot be submitted yet. */
  blockers: string[];
}

export function SubmitDraft({ threadId, draft, label, blockers }: SubmitDraftProps) {
  const { can } = useOrganization();
  const submit = useStep(threadId, "Submitted for approval");
  if (!can("edit_drafts")) return null;
  return (
    <div className="flex flex-col items-start gap-2 border-t border-line pt-4">
      <Button
        size="sm"
        aria-label={`Submit for approval: ${label}`}
        loading={submit.isPending}
        disabled={blockers.length > 0}
        onClick={() =>
          submit.mutate({
            path: "/requests",
            body: { draft_id: draft.id, based_on: draft.revision.number },
          })
        }
      >
        Submit for approval
      </Button>
      {blockers.length > 0 && (
        <ul className="flex flex-col gap-1 text-small wrap-anywhere text-muted">
          {blockers.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
      {submit.error && <Notice tone="danger">{describeError(submit.error)}</Notice>}
    </div>
  );
}

interface ApprovalProps {
  threadId: string;
  reply: Reply;
  workflow: UseQueryResult<Workflow>;
}

/** Where the submitted reply stands, or why the last one came back. */
export function Approval({ threadId, reply, workflow }: ApprovalProps) {
  const { data, error, isFetching, refetch } = workflow;
  if (!data) {
    if (!error) return null; // The drafts can be read meanwhile.
    return (
      <Card title="Approval">
        <ErrorState
          title="The approval could not be loaded"
          description={describeError(error as ApiError)}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      </Card>
    );
  }
  const { current, last_closed: closed, daily_limit: limit } = data;
  if (!current) return closed && <Closed closed={closed} />;
  return (
    <Card title="Approval">
      <Current threadId={threadId} reply={reply} current={current} />
      {limit && current.status === "pending" && (
        <p className="text-small text-muted">
          Replies that name your product: {reply.poster?.name ?? "the person posting"} has{" "}
          {limit.remaining} of {limit.limit} left for today.
        </p>
      )}
    </Card>
  );
}

const ENDED = {
  edited: "a newer version was saved",
  poster_changed: "the person who posts was changed",
  thread_dismissed: "the thread was dismissed",
};

function Closed({ closed }: { closed: NonNullable<Workflow["last_closed"]> }) {
  const at = closed.closed_at ? ` on ${formatDate(closed.closed_at)}` : "";
  return (
    <Attention>
      {closed.status === "sent_back" ? (
        <>
          <p className="font-medium">
            {closed.closed_by_email ?? "A reviewer"} sent version {closed.revision_number} back{at}.
          </p>
          <p className="whitespace-pre-wrap">{closed.comment}</p>
        </>
      ) : (
        <p>
          The last submission ended{at}
          {closed.end_reason && ` because ${ENDED[closed.end_reason]}`}. Submit a draft again when it
          is ready.
        </p>
      )}
    </Attention>
  );
}

const STATUS = {
  pending: { label: "Waiting for approval", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  published: { label: "Published", tone: "success" },
  tracked: { label: "Published and tracked", tone: "success" },
  // Closed requests are never the current one.
  sent_back: { label: "Sent back", tone: "danger" },
  ended: { label: "Ended", tone: "neutral" },
} as const;

interface CurrentProps {
  threadId: string;
  reply: Reply;
  current: NonNullable<Workflow["current"]>;
}

function Current({ threadId, reply, current }: CurrentProps) {
  const { can } = useOrganization();
  const approve = useStep(threadId, "The reply is approved");
  const { status, poster } = current;
  const kind = reply.drafts.find(({ id }) => id === current.draft_id)?.kind;
  const isPending = status === "pending";
  const isOpen = isPending || status === "approved";
  return (
    <>
      <div className="flex flex-col items-start gap-1 wrap-anywhere">
        <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>
        <p>
          {kind ? KIND_WORDS[kind].label : "Draft"}, version {current.revision_number}. Submitted by{" "}
          {current.submitted_by_email ?? "a deleted account"} on {formatDate(current.submitted_at)}.
        </p>
        {current.approved_at && (
          <p>
            Approved by {current.approved_by_email ?? "a deleted account"} on{" "}
            {formatDate(current.approved_at)}
            {poster && ` for ${poster.name} (u/${poster.reddit_username}) to post`}.
          </p>
        )}
        {current.published_at && <p>Published on {formatDate(current.published_at)}.</p>}
      </div>
      {isOpen && current.blocked_by.length > 0 && (
        <Attention>
          <p className="font-medium">
            {isPending ? "This cannot be approved now." : "This cannot be posted now."}
          </p>
          {current.blocked_by.map(({ code, message }) => (
            <p key={code}>{message}</p>
          ))}
        </Attention>
      )}
      {(current.published_at || (status === "approved" && can("publish_replies"))) && (
        <PublishPanel key={current.id} threadId={threadId} current={current} />
      )}
      {isOpen && can("approve_drafts") && (
        <div className="flex flex-wrap gap-2">
          {isPending && (
            <Button
              loading={approve.isPending}
              disabled={current.blocked_by.length > 0}
              onClick={() => approve.mutate({ path: `/requests/${current.id}/approve` })}
            >
              Approve
            </Button>
          )}
          <SendBack threadId={threadId} requestId={current.id} />
        </div>
      )}
      {approve.error && <Notice tone="danger">{describeError(approve.error)}</Notice>}
    </>
  );
}

function SendBack({ threadId, requestId }: { threadId: string; requestId: string }) {
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState("");
  const send = useStep(threadId, "Sent back with your comment");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!comment.trim()) return;
    send.mutate({ path: `/requests/${requestId}/send-back`, body: { comment } });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={<Button variant="secondary">Send back</Button>}
      title="Send this reply back"
      description="The person who submitted it is told. They can change it and submit it again."
    >
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <FormField label="What should change?">
          <Textarea
            maxLength={MAX_COMMENT}
            disabled={send.isPending}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
        </FormField>
        {send.error && <Notice tone="danger">{describeError(send.error)}</Notice>}
        <div className="flex justify-end">
          <Button type="submit" loading={send.isPending} disabled={!comment.trim()}>
            Send back
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
