"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/page-header";
import { Attention } from "@/components/attention";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useAnnounceChange } from "@/lib/announce";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { NoAccess } from "../no-access";
import { useProposal, useSubreddit, type Proposal, type SubredditView } from "../policy-api";
import { WHO_CONFIRMS, WHO_PASTES } from "../wording";
import { InForce } from "./in-force";
import { PolicyDetails } from "./policy-details";
import { ReviewForm, type Review } from "./review-form";
import { RulesForm } from "./rules-form";
import { RulesText } from "./rules-text";
import { VersionHistory } from "./version-history";

/** Longer than the AI normally needs, with its retries. */
const SLOW_MS = 5 * 60_000;

export function SubredditRules({ subreddit }: { subreddit: string }) {
  const { can, pagePath } = useOrganization();
  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-2 text-small">
        <Link href={pagePath("/policies")} className={linkClass}>
          Subreddit rules
        </Link>
      </nav>
      <PageHeader title={`r/${subreddit}`} description="The rules and what they allow." />
      {can("view_work") ? <Loaded subreddit={subreddit} /> : <NoAccess />}
    </>
  );
}

function Loaded({ subreddit }: { subreddit: string }) {
  const { data, error, isFetching, refetch } = useSubreddit(subreddit);
  if (data) return <Content view={data} reload={refetch} />;
  if (error) {
    const problem = error as ApiError;
    return problem.status === 422 ? (
      <ErrorState
        title="This is not a subreddit"
        description="Names have 2 to 21 letters, numbers or underscores."
      />
    ) : (
      <ErrorState
        title="The policy could not be loaded"
        description={describeError(problem)}
        requestId={problem.requestId}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return (
    <Loading label="Loading the policy">
      <div className="flex flex-col gap-5">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    </Loading>
  );
}

function Content({ view, reload }: { view: SubredditView; reload: () => Promise<unknown> }) {
  const { can } = useOrganization();
  const mayConfirm = can("approve_policies");
  const { subreddit, current, open_proposal: open } = view;
  // Without newer rules, a re-check looks again at the proposal behind the current policy.
  const proposalId = open?.id ?? (mayConfirm ? (current?.proposal_id ?? null) : null);
  const proposal = useProposal(subreddit, proposalId);
  const [review, setReview] = useState<Review | null>(null);
  useAnnounceChange(
    open && proposal.data
      ? proposal.data.status === "pending"
        ? "The AI is reading the rules"
        : "The rules are read and wait for review"
      : null,
  );
  const top = useRef<HTMLDivElement>(null);
  const isReviewing = review !== null;
  const wasReviewing = useRef(false);

  // The review replaces the page's content, so take the reader to its start and back.
  useEffect(() => {
    if (wasReviewing.current !== isReviewing) top.current?.focus();
    wasReviewing.current = isReviewing;
  }, [isReviewing]);

  function start(read: Proposal) {
    if (!read.recommendation) return;
    const isRecheck = !open && current !== null;
    setReview({
      proposal: { ...read, recommendation: read.recommendation },
      version: view.version,
      policy: isRecheck ? current.policy : read.recommendation.policy,
      notes: isRecheck ? current.notes : {},
      isRecheck,
    });
  }

  return (
    <div ref={top} tabIndex={-1} className="flex flex-col gap-5 outline-none">
      {review ? (
        <ReviewForm
          review={review}
          // Checked while the page is open, so nobody fills in a form that will be refused.
          isOutdated={view.version !== review.version || proposalId !== review.proposal.id}
          onClose={() => setReview(null)}
          onReload={async () => {
            await reload();
            setReview(null);
          }}
        />
      ) : (
        <>
          <InForce
            view={view}
            mayConfirm={mayConfirm}
            actions={
              mayConfirm &&
              !open && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={proposal.isFetching && !proposal.data}
                  onClick={() => (proposal.data ? start(proposal.data) : void proposal.refetch())}
                >
                  Review again
                </Button>
              )
            }
          />
          {open && (
            <OpenProposal
              proposal={proposal.data}
              error={proposal.error as ApiError | null}
              retry={() => void proposal.refetch()}
              replacesPolicy={current !== null}
              mayConfirm={mayConfirm}
              onReview={start}
            />
          )}
          <PasteRules view={view} />
          {current && (
            <Card title="Confirmed policy" description="Each conclusion and the rule text behind it.">
              <PolicyDetails policy={current.policy} notes={current.notes} />
              <h3 className="font-medium">Rules it was read from</h3>
              <RulesText text={current.rules_text} className="max-h-80" />
            </Card>
          )}
          <VersionHistory subreddit={subreddit} />
        </>
      )}
    </div>
  );
}

interface OpenProposalProps {
  proposal: Proposal | undefined;
  error: ApiError | null;
  retry: () => void;
  replacesPolicy: boolean;
  mayConfirm: boolean;
  onReview: (proposal: Proposal) => void;
}

function OpenProposal({
  proposal,
  error,
  retry,
  replacesPolicy,
  mayConfirm,
  onReview,
}: OpenProposalProps) {
  if (!proposal) {
    return (
      <Card title="Newest rules">
        {error ? (
          <ErrorState
            title="The proposal could not be loaded"
            description={describeError(error)}
            onRetry={retry}
          />
        ) : (
          <Loading label="Loading the proposal">
            <Skeleton className="h-24 w-full" />
          </Loading>
        )}
      </Card>
    );
  }
  const { status, recommendation } = proposal;
  return (
    <Card
      title={status === "pending" ? "The AI is reading the rules" : "Waiting for review"}
      description={`Rules pasted on ${formatDate(proposal.created_at)} by ${proposal.proposed_by ?? "a deleted account"}.`}
    >
      {status === "pending" ? (
        <Reading startedAt={proposal.created_at} />
      ) : (
        <>
          {proposal.message && (
            <Attention>
              <p>{proposal.message}</p>
            </Attention>
          )}
          <p>
            {replacesPolicy
              ? "This is only a suggestion. The policy above stays in force until this one is confirmed."
              : "This is only a suggestion. It allows nothing until it is confirmed."}
          </p>
          {mayConfirm ? (
            <div>
              <Button onClick={() => onReview(proposal)}>
                {status === "failed" ? "Write the policy by hand" : "Review and confirm"}
              </Button>
            </div>
          ) : (
            <p className="text-muted">{WHO_CONFIRMS}</p>
          )}
          {!mayConfirm && status === "ready" && recommendation && (
            <PolicyDetails policy={recommendation.policy} reasons={recommendation.reasons} />
          )}
        </>
      )}
    </Card>
  );
}

function Reading({ startedAt }: { startedAt: string }) {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    const left = Date.parse(startedAt) + SLOW_MS - Date.now();
    const timer = setTimeout(() => setIsSlow(true), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [startedAt]);
  return (
    <>
      <Loading label="The AI is reading the rules">
        <Skeleton className="h-16 w-full" />
      </Loading>
      <p className="text-muted">
        {isSlow
          ? "This takes longer than it should. It goes on in the background. If nothing changes, paste the rules again."
          : "You can leave this page. The suggestion will be here when it is ready."}
      </p>
    </>
  );
}

function PasteRules({ view }: { view: SubredditView }) {
  const { can } = useOrganization();
  const [isOpen, setIsOpen] = useState(false);
  const isFirst = view.state === "none";
  if (!can("propose_policies")) {
    return (
      <Card title={isFirst ? "Rules" : "Have the rules changed?"}>
        <p className="text-muted">{WHO_PASTES}</p>
      </Card>
    );
  }
  return (
    <Card
      title={isFirst ? "Paste the rules" : "Have the rules changed?"}
      description={
        isFirst
          ? "The AI suggests a policy from them, and a person confirms it."
          : "Paste the newer rules. The AI reads them again, and a person confirms the result."
      }
    >
      {isFirst || isOpen ? (
        <RulesForm subreddit={view.subreddit} onSent={() => setIsOpen(false)} />
      ) : (
        <div>
          <Button variant="secondary" onClick={() => setIsOpen(true)}>
            Paste newer rules
          </Button>
        </div>
      )}
    </Card>
  );
}
