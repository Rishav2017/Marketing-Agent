import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { TOPICS, type Notes, type Policy, type Reason, type Topic } from "../policy-api";
import { choice, MINIMUMS, TOPIC_LABELS } from "../wording";
import { Quote } from "./rules-text";

interface PolicyDetailsProps {
  policy: Policy;
  notes?: Notes;
  /** What our checks said about the AI's answer. */
  reasons?: readonly Reason[];
}

/** A policy to read: each conclusion with the rule text it rests on. */
export function PolicyDetails({ policy, notes = {}, reasons = [] }: PolicyDetailsProps) {
  return (
    <dl className="flex flex-col divide-y divide-line">
      {TOPICS.map((topic) => (
        <div key={topic} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
          <dt className="font-medium">{TOPIC_LABELS[topic]}</dt>
          <dd className="flex flex-col items-start gap-2">
            <Conclusion topic={topic} policy={policy} />
            {notes[topic] && (
              <p className="wrap-anywhere whitespace-pre-wrap">Reason given: {notes[topic]}</p>
            )}
            <Reasons reasons={reasons.filter((reason) => reason.topic === topic)} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Reasons({ reasons }: { reasons: readonly Reason[] }) {
  return reasons.map(({ message, needs_review: needsReview }, index) => (
    <p key={index} className={needsReview ? "text-small text-warning-ink" : "text-small text-muted"}>
      {needsReview && <strong className="font-medium">Needs a person to decide. </strong>}
      {message}
    </p>
  ));
}

function Conclusion({ topic, policy }: { topic: Topic; policy: Policy }) {
  switch (topic) {
    case "outcome":
    case "ai_content":
    case "disclosure":
    case "links":
    case "strictness": {
      const { value, quotes } = policy[topic];
      const { label, tone } = choice(topic, value);
      return (
        <>
          <Badge tone={tone}>{label}</Badge>
          <Quotes quotes={quotes} />
        </>
      );
    }
    case "min_account_age_days":
    case "min_karma": {
      const { status, value, quotes } = policy[topic];
      return (
        <>
          <Badge tone={MINIMUMS[status].tone}>
            {value === null ? MINIMUMS[status].label : value.toLocaleString("en")}
          </Badge>
          <Quotes quotes={quotes} />
        </>
      );
    }
    case "promotional_thread": {
      const thread = policy.promotional_thread;
      return thread ? <Statement text={thread.text} quote={thread.quote} /> : <None />;
    }
    default: {
      const statements = policy[topic];
      if (statements.length === 0) return <None />;
      return statements.map(({ text, quote }, index) => (
        <Statement key={index} text={text} quote={quote} />
      ));
    }
  }
}

function None() {
  return <p className="text-muted">None recorded</p>;
}

function Statement({ text, quote }: { text: string; quote: string }): ReactNode {
  return (
    <div className="flex flex-col gap-1">
      <p className="wrap-anywhere">{text}</p>
      <Quote text={quote} />
    </div>
  );
}

function Quotes({ quotes }: { quotes: readonly string[] }) {
  if (quotes.length === 0) return <p className="text-small text-muted">No rule text recorded</p>;
  return quotes.map((quote, index) => <Quote key={index} text={quote} />);
}
