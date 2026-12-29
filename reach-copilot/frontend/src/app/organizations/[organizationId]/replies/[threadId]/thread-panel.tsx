import { useMutation } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { Attention } from "@/components/attention";
import { REASON_DELETED } from "@/components/threads/wording";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import {
  MAX_COMMENTS,
  MAX_POST,
  textSchema,
  useReplyAddress,
  useThreadText,
  type Thread,
  type ThreadText,
} from "../reply-api";
import { intentWords } from "../wording";

export interface Paste {
  post: string;
  comments: string;
}
export const EMPTY_PASTE: Paste = { post: "", comments: "" };

interface ThreadPanelProps {
  thread: Thread;
  /** Kept by the page, so that it can warn before leaving. Null while the form is closed. */
  paste: Paste | null;
  onPaste: (paste: Paste | null) => void;
}

export function ThreadPanel({ thread, paste, onPaste }: ThreadPanelProps) {
  return (
    <Card title="Thread">
      <Facts thread={thread} />
      <div id="thread-text" className="flex scroll-mt-20 flex-col gap-4 border-t border-line pt-4">
        <Text threadId={thread.id} paste={paste} onPaste={onPaste} />
      </div>
    </Card>
  );
}

function Facts({ thread }: { thread: Thread }) {
  const { score } = thread;
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
      <Fact name="Subreddit">{thread.community ? `r/${thread.community}` : "Not known"}</Fact>
      <Fact name="Posted">{thread.posted_at ? formatDate(thread.posted_at) : "Not known"}</Fact>
      <Fact name="Google position">
        {thread.google_position_checked_at
          ? `${thread.google_position ?? "Not on page one"}, checked ${formatDate(thread.google_position_checked_at)}`
          : "Not checked"}
      </Fact>
      <Fact name="Score">
        {score ? (score.is_opportunity ? `${score.total} of 100` : "Not an opportunity") : "Not scored yet"}
      </Fact>
      {score && (
        <div className="col-span-2">
          <dt className="text-small text-muted">Intent</dt>
          <dd className="flex flex-col items-start gap-1">
            <Badge tone="accent">{intentWords(score.intent_type)}</Badge>
            <span className="wrap-anywhere text-muted">{score.reason ?? REASON_DELETED}</span>
          </dd>
        </div>
      )}
      <div className="col-span-2">
        <dt className="text-small text-muted">Link</dt>
        <dd>
          <a
            href={thread.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${linkClass} wrap-anywhere`}
          >
            {thread.url}
            <ExternalLink aria-hidden className="ml-1 inline size-3.5" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </dd>
      </div>
    </dl>
  );
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-small text-muted">{name}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

type TextProps = Pick<ThreadPanelProps, "paste" | "onPaste"> & { threadId: string };

function Text({ threadId, paste, onPaste }: TextProps) {
  const { can } = useOrganization();
  const { data: text, error, isPending, isFetching, refetch } = useThreadText(threadId);
  if (isPending) {
    return (
      <Loading label="Loading the thread's text">
        <Skeleton className="h-32 w-full" />
      </Loading>
    );
  }
  if (error && text === undefined) {
    return (
      <ErrorState
        title="The thread's text could not be loaded"
        description={describeError(error as ApiError)}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  const mayEdit = can("edit_drafts");
  if (mayEdit && (paste || !text)) {
    return (
      <PasteForm
        threadId={threadId}
        paste={paste ?? EMPTY_PASTE}
        onPaste={onPaste}
        replaces={Boolean(text)}
      />
    );
  }
  if (!text) return <p className="text-muted">Nobody has added the text of this thread yet.</p>;
  return (
    <>
      <OutsideText title="Original post" text={text.post} />
      {text.comments && <OutsideText title="Comments" text={text.comments} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-small text-muted">Will be deleted on {formatDate(text.delete_at)}.</p>
        {mayEdit && (
          <Button variant="secondary" size="sm" onClick={() => onPaste(pasteOf(text))}>
            Replace the text
          </Button>
        )}
      </div>
    </>
  );
}

function pasteOf(text: ThreadText): Paste {
  return { post: text.post, comments: text.comments ?? "" };
}

/** Written by strangers: always plain text, never markup. */
function OutsideText({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="font-medium">{title}</h3>
      <div
        role="region"
        aria-label={title}
        tabIndex={0}
        className="focus-ring max-h-80 overflow-y-auto xl:max-h-none rounded-control bg-canvas p-3 wrap-anywhere whitespace-pre-wrap"
      >
        {text}
      </div>
    </div>
  );
}

type PasteFormProps = Omit<TextProps, "paste"> & { paste: Paste; replaces: boolean };

function PasteForm({ threadId, paste, onPaste, replaces }: PasteFormProps) {
  const { thread, refresh } = useReplyAddress(threadId);
  const toast = useToast();
  const save = useMutation<ThreadText, ApiError, Paste>({
    mutationFn: (body) => api.put(`${thread}/text`, textSchema, body),
    onSuccess: async () => {
      await refresh();
      onPaste(null);
      toast({ tone: "success", title: "The thread's text is saved" });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (paste.post.trim()) save.mutate(paste);
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-muted">
        Copy the post and the comments that matter from Reddit. We remove usernames, votes and buttons.
      </p>
      {replaces && (
        <Attention>
          <p>New text removes the research and the checks made from the old one.</p>
        </Attention>
      )}
      <FormField label="Text of the post">
        <Textarea
          rows={6}
          maxLength={MAX_POST}
          disabled={save.isPending}
          value={paste.post}
          onChange={(event) => onPaste({ ...paste, post: event.target.value })}
        />
      </FormField>
      <FormField label="Comments" optional>
        <Textarea
          rows={4}
          maxLength={MAX_COMMENTS}
          disabled={save.isPending}
          value={paste.comments}
          onChange={(event) => onPaste({ ...paste, comments: event.target.value })}
        />
      </FormField>
      {save.error && <Notice tone="danger">{describeError(save.error)}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={save.isPending} disabled={!paste.post.trim()}>
          Save the text
        </Button>
        {replaces && (
          <Button variant="ghost" disabled={save.isPending} onClick={() => onPaste(null)}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
