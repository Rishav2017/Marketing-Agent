"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import {
  MAX_COMMENTS_LENGTH,
  MAX_POST_LENGTH,
  savedTextSchema,
  useRefreshThreads,
  useThreadsAddress,
  useThreadText,
  type Thread,
  type ThreadText,
} from "@/components/threads/thread-api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Notice } from "@/components/ui/notice";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";
import { useUnsavedWarning } from "@/lib/use-unsaved-warning";

interface ThreadTextCardProps {
  thread: Thread;
  /** Gets the job that scores the thread from the new text. */
  onSaved: (jobRunId: string) => void;
}

/** The post and comments a person copied from Reddit. We never fetch them ourselves. */
export function ThreadTextCard({ thread, onSaved }: ThreadTextCardProps) {
  const { can } = useOrganization();
  const { data: text, error, isFetching, refetch } = useThreadText(thread.id);
  const [isReplacing, setIsReplacing] = useState(false);
  const mayEdit = can("edit_drafts") && thread.status !== "dismissed";

  return (
    <Card
      title="Thread text"
      description="The post and comments, pasted by your team. We never read Reddit ourselves."
      actions={
        text &&
        !isReplacing &&
        can("edit_drafts") && (
          <>
            {mayEdit && (
              <Button variant="secondary" size="sm" onClick={() => setIsReplacing(true)}>
                Replace
              </Button>
            )}
            <DeleteText thread={thread} />
          </>
        )
      }
    >
      {text === undefined ? (
        error ? (
          <ErrorState
            title="The text could not be loaded"
            description={describeError(error as ApiError)}
            requestId={(error as ApiError).requestId}
            onRetry={() => void refetch()}
            retrying={isFetching}
          />
        ) : (
          <Loading label="Loading the text">
            <Skeleton className="h-32 w-full" />
          </Loading>
        )
      ) : mayEdit && (text === null || isReplacing) ? (
        <TextForm
          thread={thread}
          onCancel={text ? () => setIsReplacing(false) : undefined}
          onSaved={(jobRunId) => {
            setIsReplacing(false);
            onSaved(jobRunId);
          }}
        />
      ) : text ? (
        <SavedText text={text} />
      ) : (
        <p className="text-muted">
          {thread.status === "dismissed"
            ? "A dismissed thread keeps no text. Restore it to add some."
            : "Nobody has added it yet. An Owner or a Reviewer can."}
        </p>
      )}
    </Card>
  );
}

function SavedText({ text }: { text: ThreadText }) {
  return (
    <>
      <p className="text-muted">
        Added on {formatDate(text.added_at)}. It is deleted automatically on{" "}
        {formatDate(text.delete_at)}, or at once if the thread is dismissed.
      </p>
      <PlainText label="Post" text={text.post} />
      {text.comments !== null && <PlainText label="Comments" text={text.comments} />}
    </>
  );
}

/** Outside text, so it is shown exactly as it is: no links, no formatting. */
function PlainText({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="font-medium">{label}</h3>
      <div
        role="region"
        aria-label={label}
        tabIndex={0}
        className="focus-ring max-h-96 overflow-y-auto rounded-control border border-line bg-canvas p-3 wrap-anywhere whitespace-pre-wrap"
      >
        {text}
      </div>
    </div>
  );
}

function atMost(length: number) {
  return z.string().max(length, `Use at most ${length.toLocaleString("en")} characters.`);
}

const pastedText = z.object({
  post: atMost(MAX_POST_LENGTH).refine((post) => post.trim() !== "", "Paste the text of the post."),
  comments: atMost(MAX_COMMENTS_LENGTH),
});

interface TextFormProps {
  thread: Thread;
  /** Left out when there is no text to go back to. */
  onCancel?: () => void;
  onSaved: (jobRunId: string) => void;
}

function TextForm({ thread, onCancel, onSaved }: TextFormProps) {
  const { queryKey, path } = useThreadsAddress(thread.id);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { register, submit, problem, formState } = useApiForm(pastedText, {
    defaultValues: { post: "", comments: "" },
  });
  useUnsavedWarning(formState.isDirty && !formState.isSubmitSuccessful);
  return (
    <form
      noValidate
      aria-label="Thread text"
      className="flex flex-col gap-4"
      onSubmit={submit(async (values) => {
        const { job_run_id: jobRunId, ...text } = await api.put(
          `${path}/text`,
          savedTextSchema,
          values,
        );
        queryClient.setQueryData([...queryKey, "text"], text);
        toast({ tone: "success", title: "Text saved" });
        onSaved(jobRunId);
      })}
    >
      <p className="text-muted">
        Open the thread on Reddit, copy the post and the comments that matter, and paste them here.
        Usernames and votes are removed before saving. The text is kept for a limited time, and you
        will see the date it is deleted.
      </p>
      <FormProblem error={problem} />
      <FormField label="Post" error={formState.errors.post?.message}>
        <Textarea rows={8} {...register("post")} />
      </FormField>
      <FormField label="Comments" optional error={formState.errors.comments?.message}>
        <Textarea rows={6} {...register("comments")} />
      </FormField>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={formState.isSubmitting}>
          Save text
        </Button>
        {onCancel && (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

function DeleteText({ thread }: { thread: Thread }) {
  const { queryKey, path } = useThreadsAddress(thread.id);
  const queryClient = useQueryClient();
  const refresh = useRefreshThreads();
  const toast = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const remove = useMutation<undefined, ApiError>({
    mutationFn: () => api.delete(`${path}/text`, z.undefined()),
    onSuccess: () => {
      setIsOpen(false);
      toast({ tone: "success", title: "Text deleted" });
      queryClient.setQueryData([...queryKey, "text"], null);
      return refresh(); // The AI's sentence about the text went with it.
    },
  });
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open);
        remove.reset();
      }}
      trigger={
        <Button variant="ghost" size="sm">
          Delete
        </Button>
      }
      title="Delete the thread’s text?"
      description="The post and comments are deleted for good, and so is what the AI wrote about them. The thread and its score stay."
      actions={
        <>
          <DialogClose>
            <Button variant="secondary">Keep it</Button>
          </DialogClose>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            Delete text
          </Button>
        </>
      }
    >
      {remove.error && <Notice tone="danger">{describeError(remove.error)}</Notice>}
    </Dialog>
  );
}
