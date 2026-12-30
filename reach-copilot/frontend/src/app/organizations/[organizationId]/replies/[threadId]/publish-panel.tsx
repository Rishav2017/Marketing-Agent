import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { Attention } from "@/components/attention";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";
import {
  openedSchema,
  usePublishing,
  useReplyAddress,
  type OpenedReply,
  type Workflow,
} from "../reply-api";

interface PublishPanelProps {
  threadId: string;
  /** An approved or published reply. */
  current: NonNullable<Workflow["current"]>;
}

/** Hands the approved reply to its publisher, who posts it, and asks where it is. */
export function PublishPanel({ threadId, current }: PublishPanelProps) {
  const { data, error, isFetching, refetch } = usePublishing(threadId, current.id);
  if (!data) {
    return error ? (
      <ErrorState
        title="The steps for posting could not be loaded"
        description={describeError(error as ApiError)}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    ) : (
      <Loading label="Loading the steps for posting">
        <Skeleton className="h-10 w-60" />
      </Loading>
    );
  }
  if (data.published) {
    return (
      <p>
        <ExternalLink href={data.published.url}>See the reply on Reddit</ExternalLink>
      </p>
    );
  }
  if (current.status !== "approved") return null;
  if (!data.is_publisher) {
    return <p className="text-muted">Only {current.poster?.name ?? "its publisher"} can post it.</p>;
  }
  return <Post threadId={threadId} current={current} warnings={data.warnings} />;
}

type Handed = OpenedReply & { copied: boolean };

interface PostProps extends PublishPanelProps {
  warnings: OpenedReply["warnings"];
}

function Post({ threadId, current, warnings }: PostProps) {
  const { can } = useOrganization();
  const { reply, refresh } = useReplyAddress(threadId);
  const [handed, setHanded] = useState<Handed | null>(null);
  const [posted, setPosted] = useState(false);
  const request = `${reply}/requests/${current.id}` as const;

  const open = useMutation<Handed, ApiError>({
    mutationFn: async () => {
      setHanded(null);
      // The server checks the reply once more before it gives out the text.
      const opened = await api.post(`${request}/open`, openedSchema);
      // Copy first: a browser refuses it once the new tab is in front.
      const copied = await copy(opened.text);
      if (copied) window.open(opened.thread_url, "_blank", "noopener,noreferrer");
      return { ...opened, copied };
    },
    onSuccess: setHanded,
    onSettled: refresh,
  });

  return (
    <section aria-label="Post the reply" className="flex flex-col items-start gap-4">
      {warnings.length > 0 && (
        <Attention>
          <p className="font-medium">About your Reddit account. You decide whether to post.</p>
          {warnings.map(({ code, message }) => (
            <p key={code}>{message}</p>
          ))}
        </Attention>
      )}
      <p>You post this reply yourself: paste it into the thread and send it from your own account.</p>
      <Button
        variant={current.opened_at ? "secondary" : "primary"}
        loading={open.isPending}
        disabled={current.blocked_by.length > 0}
        onClick={() => open.mutate()}
      >
        Copy reply and open thread
      </Button>
      {open.error && <Notice tone="danger">{describeError(open.error)}</Notice>}
      {handed && <HandedOver handed={handed} />}
      {(handed || current.opened_at) &&
        (posted ? (
          <WhereItIs request={request} refresh={refresh} />
        ) : (
          <div className="flex flex-col items-start gap-2">
            <Button onClick={() => setPosted(true)}>I posted it</Button>
            <p className="text-small text-muted">
              Not posting it after all?{" "}
              {can("approve_drafts") ? "Send it back." : "Ask a reviewer to send it back."}
            </p>
          </div>
        ))}
    </section>
  );
}

function HandedOver({ handed }: { handed: Handed }) {
  const link = <ExternalLink href={handed.thread_url}>Open the thread</ExternalLink>;
  if (handed.copied) {
    return (
      <Notice tone="success">
        <p>The reply is copied and the thread opens in a new tab. No new tab? {link}</p>
      </Notice>
    );
  }
  return (
    <div className="flex w-full flex-col gap-2">
      <Notice tone="danger">
        <p>Your browser did not allow copying. Copy the text below by hand, then open the thread.</p>
      </Notice>
      <FormField label="Approved reply">
        <Textarea
          readOnly
          rows={8}
          value={handed.text}
          onFocus={(event) => event.currentTarget.select()}
        />
      </FormField>
      <p>{link}</p>
    </div>
  );
}

const addressSchema = z.object({
  url: z.string().trim().min(1, "Paste the address of your reply."),
});

function WhereItIs({ request, refresh }: { request: `/${string}`; refresh: () => Promise<void> }) {
  const toast = useToast();
  const { register, submit, formState, problem } = useApiForm(addressSchema, {
    defaultValues: { url: "" },
    // A 422 is always about the address, whatever its code.
    fieldsOf: ({ status, message }) => (status === 422 ? [{ field: "url", message }] : []),
  });
  const send = submit(async (values) => {
    await api.post(`${request}/publish`, z.object({ url: z.string() }), values);
    toast({ tone: "success", title: "Marked as published" });
    await refresh();
  });

  return (
    <form noValidate onSubmit={send} className="flex w-full max-w-xl flex-col items-start gap-4">
      <div className="w-full">
        <FormField
          label="Address of your reply"
          hint="On Reddit, click the time next to your reply and copy the address of that page."
          error={formState.errors.url?.message}
          disabled={formState.isSubmitting}
        >
          <Input type="url" autoFocus autoComplete="off" {...register("url")} />
        </FormField>
      </div>
      {problem && <Notice tone="danger">{describeError(problem)}</Notice>}
      <Button type="submit" loading={formState.isSubmitting}>
        Mark as published
      </Button>
    </form>
  );
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={linkClass}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
