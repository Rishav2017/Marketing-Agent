"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Attention } from "@/components/attention";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError, type FieldProblem } from "@/lib/api/client";
import { asSentence, describeError } from "@/lib/api/describe-error";
import {
  TOPICS,
  usePolicyAddress,
  versionSchema,
  type Notes,
  type Policy,
  type Proposal,
  type Topic,
  type Version,
} from "../policy-api";
import { TOPIC_LABELS } from "../wording";
import { RulesText } from "./rules-text";
import { topicElementId, TopicEditor } from "./topic-editor";
import { findGaps, tidy, type TopicProblem } from "./tidy";

/** What the Admin saw when the review began. Later changes elsewhere do not alter it. */
export interface Review {
  proposal: Proposal & { recommendation: NonNullable<Proposal["recommendation"]> };
  /** The policy version it builds on, 0 if there was none. */
  version: number;
  policy: Policy;
  notes: Notes;
  isRecheck: boolean;
}

interface ReviewFormProps {
  review: Review;
  isOutdated: boolean;
  onClose: () => void;
  onReload: () => Promise<void>;
}

const GROUPS: readonly { title: string; topics: readonly Topic[] }[] = [
  {
    title: "Your product",
    topics: ["outcome", "mention_conditions", "self_promotion_limits", "promotional_thread"],
  },
  { title: "Writing", topics: ["ai_content", "disclosure", "disclosure_details"] },
  { title: "Links", topics: ["links", "link_conditions"] },
  { title: "Accounts and moderation", topics: ["min_account_age_days", "min_karma", "strictness"] },
];

export function ReviewForm({ review, isOutdated, onClose, onReload }: ReviewFormProps) {
  const { proposal, version, isRecheck } = review;
  const { subreddit, recommendation } = proposal;
  const queryClient = useQueryClient();
  const toast = useToast();
  const { path } = usePolicyAddress(subreddit);
  const { queryKey } = usePolicyAddress();
  const [policy, setPolicy] = useState(review.policy);
  const [notes, setNotes] = useState(review.notes);
  const [gaps, setGaps] = useState<TopicProblem[]>([]);
  const isChanged = !isSame(policy, review.policy) || !isSame(notes, review.notes);

  const confirm = useMutation<Version, ApiError, Policy>({
    mutationFn: (tidied) =>
      api.post(`${path}/proposals/${proposal.id}/confirm`, versionSchema, {
        version,
        policy: tidied,
        notes,
      }),
    onSuccess: (saved) => {
      toast({
        tone: "success",
        title: "Policy confirmed",
        description: `Version ${saved.version} of r/${subreddit} is now in force.`,
      });
      onClose();
      return queryClient.invalidateQueries({ queryKey });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const tidied = tidy(policy);
    const found = findGaps(tidied);
    setPolicy(tidied);
    setGaps(found);
    confirm.reset();
    if (found.length === 0) confirm.mutate(tidied);
  }

  const refused = confirm.error;
  const problems = [...gaps, ...(refused?.fields ?? []).map(readProblem)];
  const cannotBeSaved = isOutdated || refused?.status === 409;

  return (
    <form noValidate aria-label="Review the policy" onSubmit={submit} className="flex flex-col gap-5">
      <Card
        title={isRecheck ? "Review the policy again" : "Review the suggested policy"}
        description={
          isRecheck
            ? "Compare it with the rules on Reddit today. If they are the same, confirm it again. If they changed, have the new rules pasted first."
            : "Compare each conclusion with the rule text beside it. Correct what is wrong, then confirm."
        }
      >
        {proposal.message && (
          <Attention>
            <p>{proposal.message}</p>
          </Attention>
        )}
        <p className="text-muted">
          Making the policy stricter needs no reason. Allowing more than suggested needs a reason,
          and sometimes rule text as well.
        </p>
      </Card>

      <div className="grid items-start gap-5 lg:grid-cols-[2fr_1fr]">
        <div className="order-2 flex min-w-0 flex-col gap-5 lg:order-1">
          {GROUPS.map(({ title, topics }) => (
            <Card key={title} title={title}>
              {topics.map((topic) => (
                <TopicEditor
                  key={topic}
                  topic={topic}
                  policy={policy}
                  onChange={(change) => setPolicy((now) => ({ ...now, ...change }))}
                  note={notes[topic] ?? ""}
                  onNoteChange={(note) => setNotes((now) => ({ ...now, [topic]: note }))}
                  isChanged={!isSame(policy[topic], recommendation.policy[topic])}
                  reasons={recommendation.reasons.filter((reason) => reason.topic === topic)}
                  problems={problems.filter((problem) => problem.topic === topic)}
                />
              ))}
            </Card>
          ))}
        </div>
        <Card
          title="The pasted rules"
          className="order-1 min-w-0 lg:sticky lg:top-5 lg:order-2"
        >
          <RulesText text={proposal.rules_text} className="max-h-60 lg:max-h-[70dvh]" />
        </Card>
      </div>

      {problems.length > 0 && !cannotBeSaved && (
        <Notice tone="danger">
          <p className="font-medium">The policy was not confirmed. Please correct this:</p>
          <ul className="flex flex-col gap-1">
            {problems.map(({ topic, message }, index) => (
              <li key={index} className="wrap-anywhere">
                {topic && (
                  <a href={`#${topicElementId(topic)}`} className={linkClass}>
                    {TOPIC_LABELS[topic]}
                  </a>
                )}
                {topic && ": "}
                {message}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {refused && refused.fields.length === 0 && !cannotBeSaved && (
        <Notice tone="danger">{describeError(refused)}</Notice>
      )}
      {cannotBeSaved && (
        <Notice tone="danger">
          <p className="font-medium">
            {refused?.status === 409
              ? asSentence(refused.message)
              : "The policy or the rules changed while you were reviewing."}
          </p>
          <p>Your changes here were not saved. Note down what you want to keep before you go on.</p>
        </Notice>
      )}

      <div className="flex flex-wrap gap-2">
        {cannotBeSaved ? (
          <ReloadButton onReload={onReload} />
        ) : (
          <Button type="submit" loading={confirm.isPending}>
            Confirm policy
          </Button>
        )}
        {isChanged && !cannotBeSaved ? (
          <Dialog
            trigger={
              <Button variant="secondary" disabled={confirm.isPending}>
                Cancel
              </Button>
            }
            title="Discard your changes?"
            description="Nothing you changed in this review has been saved."
            actions={
              <>
                <DialogClose>
                  <Button variant="secondary">Keep reviewing</Button>
                </DialogClose>
                <Button variant="danger" onClick={onClose}>
                  Discard changes
                </Button>
              </>
            }
          />
        ) : (
          !cannotBeSaved && (
            <Button variant="secondary" disabled={confirm.isPending} onClick={onClose}>
              Cancel
            </Button>
          )
        )}
      </div>
    </form>
  );
}

function ReloadButton({ onReload }: { onReload: () => Promise<void> }) {
  const [isLoading, setIsLoading] = useState(false);
  return (
    <Button
      loading={isLoading}
      onClick={() => {
        setIsLoading(true);
        void onReload();
      }}
    >
      Load the latest version
    </Button>
  );
}

function isSame(one: unknown, other: unknown) {
  return JSON.stringify(one) === JSON.stringify(other);
}

/** The server names fields like "policy.links" and "notes.links". */
function readProblem({ field, message }: FieldProblem): TopicProblem {
  const name = field.split(".")[1];
  return { topic: TOPICS.find((topic) => topic === name), message: asSentence(message) };
}
