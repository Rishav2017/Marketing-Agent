"use client";

import Link from "next/link";
import { useEffect } from "react";
import { useRefreshThreads, type ThreadScore } from "@/components/threads/thread-api";
import { DIMENSIONS, INTENT_LEVELS, INTENT_TYPES, REASON_DELETED } from "@/components/threads/wording";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format-date";
import { useJobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";

interface ScoreCardProps {
  score: ThreadScore | null;
  /** The job that scores the thread again from its full text, once someone added it. */
  runId: string | null;
}

export function ScoreCard({ score, runId }: ScoreCardProps) {
  const { pagePath } = useOrganization();
  return (
    <Card
      title="Score"
      description={
        <>
          Estimated by the AI. Your team’s{" "}
          <Link href={pagePath("/settings/searches#scoring")} className={linkClass}>
            weights
          </Link>{" "}
          decide the total.
        </>
      }
    >
      <ScoringProgress runId={runId} />
      {score ? (
        <Score score={score} />
      ) : (
        <p className="text-muted">
          Not scored yet. The AI scores threads after a scan, or as soon as someone adds the thread’s
          text.
        </p>
      )}
    </Card>
  );
}

function ScoringProgress({ runId }: { runId: string | null }) {
  const { id } = useOrganization();
  const { run, error } = useJobRun(id, runId);
  const refresh = useRefreshThreads();
  const status = run?.status;
  useEffect(() => {
    // Also after a failure: new text removes the sentence about the old one.
    if (status === "succeeded" || status === "failed") void refresh();
  }, [status, refresh]);

  if (runId === null) return null;
  if (error) {
    return <Notice tone="danger">We could not follow the scoring. Load the page again later.</Notice>;
  }
  if (status === "failed") {
    return <Notice tone="danger">{run?.error?.message ?? "The thread could not be scored."}</Notice>;
  }
  if (status === "succeeded") {
    return <Notice tone="success">Done. The score is up to date.</Notice>;
  }
  return (
    <p role="status" className="text-muted">
      The AI is reading the full text. The score updates by itself.
    </p>
  );
}

function Score({ score }: { score: ThreadScore }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {score.is_opportunity ? (
          <p className="text-title font-semibold tabular-nums">
            {score.total} <span className="text-body font-regular text-muted">of 100</span>
          </p>
        ) : (
          <p className="text-heading font-semibold">Not worth answering</p>
        )}
        <Badge tone={score.intent_level === "high" ? "accent" : "neutral"}>
          {INTENT_LEVELS[score.intent_level]}
        </Badge>
        <Badge>{INTENT_TYPES[score.intent_type]}</Badge>
      </div>
      {score.reason ? (
        <p className="wrap-anywhere">{score.reason}</p>
      ) : (
        <p className="text-muted">{REASON_DELETED}</p>
      )}
      <Table label="Score breakdown">
        <TableHead>
          <TableRow>
            <TableHeader>Part</TableHeader>
            <TableHeader className="text-right">Rating</TableHeader>
            <TableHeader className="text-right">Weight</TableHeader>
            <TableHeader className="text-right">Points</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {score.breakdown.map(({ dimension, known, rating, weight, contribution }) => (
            <TableRow key={dimension}>
              <TableCell>{DIMENSIONS[dimension]}</TableCell>
              <TableCell className="text-right">{known ? rating : "Unknown"}</TableCell>
              <TableCell className="text-right">{weight}</TableCell>
              <TableCell className="text-right">{contribution}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-small wrap-anywhere text-muted">
        Unknown parts do not count. Based on{" "}
        {score.based_on === "full_text" ? "the full text" : "the title and Google’s summary only"}, rated
        by {score.model} on {formatDate(score.assessed_at)}.
      </p>
    </>
  );
}
