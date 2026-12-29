"use client";

import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { AnswerText } from "./answer-text";
import {
  explain,
  requestId,
  useAnswers,
  type Answer,
  type AnswerFilter,
  type Slice,
} from "./data";
import { Pagination } from "./pagination";
import { SourceKind, SourceLink } from "./source-link";

const nothing: Record<AnswerFilter, string> = {
  all: "This engine was not asked anything in this week.",
  answered: "There are no answers in this week.",
  mentioned: "No answer in this week mentions your brand.",
  absent: "No answer in this week leaves out your brand.",
  failed: "Nothing failed in this week.",
  pending: "Nothing is waiting in this week.",
};

/** Give it a key of its slice and filter, so it starts again on the first page. */
export function Answers({ slice, filter }: { slice: Slice; filter: AnswerFilter }) {
  const [page, setPage] = useState(1);
  const { data, error, refetch, isFetching } = useAnswers(slice, filter, page);

  if (data) {
    if (data.items.length === 0) {
      return <EmptyState title="Nothing to show" description={nothing[filter]} />;
    }
    return (
      <div className="flex flex-col gap-4">
        <ul className="divide-y divide-line border-y border-line">
          {data.items.map((answer) => (
            <li key={answer.id}>
              <AnswerRow answer={answer} />
            </li>
          ))}
        </ul>
        <Pagination label="Pages of answers" page={page} total={data.total} onChange={setPage} />
      </div>
    );
  }
  if (error) {
    return (
      <ErrorState
        title="The answers could not be loaded"
        description={explain(error)}
        requestId={requestId(error)}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    );
  }
  return (
    <Loading label="Loading answers">
      <div className="flex flex-col gap-3">
        {[1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-10 w-full" />
        ))}
      </div>
    </Loading>
  );
}

function Status({ answer }: { answer: Answer }) {
  if (answer.status === "failed") return <Badge tone="danger">Failed</Badge>;
  if (answer.status === "pending") return <Badge>Waiting for an answer</Badge>;
  return answer.brand_mentioned ? (
    <Badge tone="success">Mentioned</Badge>
  ) : (
    <Badge tone="warning">Not mentioned</Badge>
  );
}

const time = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

const tones = {
  positive: <Badge tone="success">Positive</Badge>,
  neutral: <Badge>Neutral</Badge>,
  negative: <Badge tone="danger">Negative</Badge>,
};

function Tone({ answer: { brand_mentioned: mentioned, brand_sentiment: tone } }: { answer: Answer }) {
  if (!mentioned || tone === "none") return null;
  return (
    <>
      <dt>Tone about your brand, judged by AI</dt>
      <dd>{tone === null ? "Could not be judged" : tones[tone]}</dd>
    </>
  );
}

function AnswerRow({ answer }: { answer: Answer }) {
  if (answer.status !== "answered") {
    return (
      <div className="flex flex-col gap-1 py-3 pl-6">
        <p className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium wrap-anywhere">{answer.question}</span>
          <Status answer={answer} />
        </p>
        {answer.error && <p className="text-small text-muted wrap-anywhere">{answer.error}</p>}
      </div>
    );
  }
  const named = (answer.competitors ?? [])
    .filter(({ mentioned }) => mentioned)
    .sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
  return (
    <details className="group">
      <summary className="focus-ring flex cursor-pointer list-none items-start gap-2 rounded-small py-3 hover:bg-hover [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-muted transition-transform group-open:rotate-90"
        />
        <span className="flex flex-1 flex-wrap items-center justify-between gap-2">
          <span className="font-medium wrap-anywhere">{answer.question}</span>
          <Status answer={answer} />
        </span>
      </summary>
      <div className="flex flex-col gap-4 pb-5 pl-6">
        {answer.answer === null ? (
          <p className="rounded-control bg-canvas p-4 text-muted">
            The text of this answer was deleted, because it may not be kept for long. The numbers
            stay.
          </p>
        ) : (
          <div
            role="region"
            aria-label={`Answer to: ${answer.question}`}
            tabIndex={0}
            className="focus-ring max-h-96 overflow-y-auto rounded-control bg-canvas p-4"
          >
            <AnswerText answer={answer} />
          </div>
        )}
        {answer.searched_web === false && (
          <p className="text-small text-muted">Answered from memory, without searching the web.</p>
        )}
        <dl className="grid gap-x-6 gap-y-2 text-small sm:grid-cols-[auto_1fr] [&_dt]:text-muted">
          <dt>Your brand</dt>
          <dd>
            {!answer.brand_mentioned
              ? "Not mentioned"
              : answer.brand_position
                ? `Mentioned, number ${answer.brand_position} in order among you and your competitors`
                : "Mentioned"}
          </dd>
          <Tone answer={answer} />
          <dt>Competitors named</dt>
          <dd className="wrap-anywhere">{named.map(({ name }) => name).join(", ") || "None"}</dd>
          <dt>Asked</dt>
          <dd className="wrap-anywhere">
            {answer.asked_at ? time.format(new Date(answer.asked_at)) : "Unknown"}
            {answer.model && `, model ${answer.model}`}
          </dd>
          <dt>Sources</dt>
          <dd>
            {answer.sources.length === 0 ? (
              "The engine gave none"
            ) : (
              <ol className="flex flex-col gap-2">
                {answer.sources.map((source) => (
                  <li key={source.url} className="flex flex-col items-start gap-1">
                    <SourceLink source={source} />
                    <SourceKind source={source} />
                  </li>
                ))}
              </ol>
            )}
          </dd>
        </dl>
      </div>
    </details>
  );
}
