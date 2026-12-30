"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { Attention } from "@/components/attention";
import { PageHeader } from "@/components/page-header";
import { TaggedLink } from "@/components/results/tagged-link";
import { Breadcrumbs } from "@/components/shell/breadcrumbs";
import { ErrorState } from "@/components/ui/error-state";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { usePageTitle } from "@/lib/page-title";
import { useUnsavedWarning } from "@/lib/use-unsaved-warning";
import { NoAccess } from "../no-access";
import {
  useReply,
  useReplyAddress,
  useThread,
  useWorkflow,
  type DraftKind,
  type Reply,
  type Thread,
} from "../reply-api";
import { Approval } from "./approval";
import { isUnsaved, type OpenText } from "./draft-editor";
import { Drafts } from "./drafts";
import { Missing } from "./missing";
import { Panels, THREE_COLUMNS } from "./panels";
import { Prepare } from "./prepare";
import { ResearchPanel } from "./research-panel";
import { RulesPanel } from "./rules-panel";
import { ThreadPanel, type Paste } from "./thread-panel";
import { isActive, useFollowedRun } from "./use-followed-run";

export function Studio({ threadId }: { threadId: string }) {
  const { can } = useOrganization();
  if (!can("view_work")) {
    return (
      <>
        <PageHeader title="Reply Studio" />
        <NoAccess />
      </>
    );
  }
  return <LoadedStudio threadId={threadId} />;
}

function LoadedStudio({ threadId }: { threadId: string }) {
  const { pagePath } = useOrganization();
  const thread = useThread(threadId);
  const reply = useReply(threadId);
  const title = thread.data ? (thread.data.title ?? "Thread without a title yet") : "Reply Studio";
  usePageTitle(thread.data ? `Reply: ${title}` : title);
  const failed = [thread, reply].find(({ data, error }) => error && !data);
  const problem = failed?.error as ApiError | undefined;

  return (
    <>
      <Breadcrumbs
        parents={[{ label: "Reply Studio", href: pagePath("/replies") }]}
        current={thread.data ? title : "Thread"}
      />
      <PageHeader title={title} description="Prepare a helpful reply here. A person always posts it." />
      {thread.data && reply.data ? (
        <Workspace thread={thread.data} reply={reply.data} problem={reply.error as ApiError | null} />
      ) : problem ? (
        <ErrorState
          title={problem.status === 404 ? "This thread was not found" : "The reply could not be loaded"}
          description={describeError(problem)}
          requestId={problem.requestId}
          onRetry={() => {
            void thread.refetch();
            void reply.refetch();
          }}
          retrying={thread.isFetching || reply.isFetching}
        />
      ) : (
        <StudioSkeleton />
      )}
    </>
  );
}

interface WorkspaceProps {
  thread: Thread;
  reply: Reply;
  /** The last attempt to read the reply again failed. */
  problem: ApiError | null;
}

function Workspace({ thread, reply, problem }: WorkspaceProps) {
  const { pagePath } = useOrganization();
  const { refresh } = useReplyAddress(thread.id);
  const workflow = useWorkflow(thread.id);
  const [paste, setPaste] = useState<Paste | null>(null);
  // Kept here, so that nothing typed is lost when a tab or the width of the window changes.
  const [openTexts, setOpenTexts] = useState<Partial<Record<DraftKind, OpenText>>>({});
  const setOpenText = useCallback(
    (kind: DraftKind, text: OpenText | undefined) =>
      setOpenTexts((texts) => ({ ...texts, [kind]: text })),
    [],
  );

  const draftRun = (kind: DraftKind) =>
    reply.drafts.find((draft) => draft.kind === kind)?.run_id ?? null;
  const preparing = useFollowedRun(reply.run_id, refresh);
  const runs = {
    answer: useFollowedRun(draftRun("answer"), refresh),
    comparison: useFollowedRun(draftRun("comparison"), refresh),
    own: useFollowedRun(draftRun("own"), refresh),
  };
  const aiIsWriting =
    isActive(preparing) ||
    Object.values(runs).some((run) => isActive(run) && run?.kind === "rewrite_draft");

  const current = workflow.data?.current;
  const submittedKind =
    current && ["pending", "approved"].includes(current.status)
      ? reply.drafts.find(({ id }) => id === current.draft_id)?.kind
      : undefined;

  const unsavedDraft = Object.values(openTexts).some((text) => text && isUnsaved(text));
  const unsavedPaste = Boolean(paste && (paste.post.trim() || paste.comments.trim()));
  useUnsavedWarning(unsavedDraft || unsavedPaste);

  return (
    <div className="flex flex-col gap-6">
      {problem && (
        <Notice tone="danger">
          The newest state could not be loaded, so this may be out of date. {describeError(problem)}
        </Notice>
      )}
      {thread.status === "dismissed" && (
        <Attention>
          <p>
            This thread was dismissed. Restore it in{" "}
            <Link href={pagePath("/opportunities")} className={linkClass}>
              Opportunities
            </Link>{" "}
            before working on a reply.
          </p>
        </Attention>
      )}
      <Missing reply={reply} community={thread.community} />
      <Panels
        thread={<ThreadPanel thread={thread} paste={paste} onPaste={setPaste} />}
        research={
          <>
            <ResearchPanel reply={reply}>
              <Prepare
                threadId={thread.id}
                reply={reply}
                run={preparing}
                aiIsWriting={aiIsWriting}
                unsaved={unsavedDraft || unsavedPaste}
                endsRequest={submittedKind !== undefined && submittedKind !== "own"}
              />
            </ResearchPanel>
            <RulesPanel
              threadId={thread.id}
              reply={reply}
              community={thread.community}
              isApproved={current?.status === "approved"}
            />
            {reply.policy.links_allowed && reply.policy.may_mention_product && (
              <div className="lg:col-span-2">
                <TaggedLink threadId={thread.id} />
              </div>
            )}
          </>
        }
        drafts={
          <>
            <Approval threadId={thread.id} reply={reply} workflow={workflow} />
            <Drafts
              threadId={thread.id}
              reply={reply}
              workflow={workflow.data}
              runs={runs}
              aiIsWriting={aiIsWriting}
              openTexts={openTexts}
              onOpenText={setOpenText}
            />
          </>
        }
      />
    </div>
  );
}

function StudioSkeleton() {
  return (
    <Loading label="Loading the reply">
      <div className={`grid gap-6 lg:grid-cols-2 ${THREE_COLUMNS}`}>
        {Array.from({ length: 3 }, (_, panel) => (
          <Skeleton key={panel} className="h-80 w-full" />
        ))}
      </div>
    </Loading>
  );
}
