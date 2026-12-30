import { useMutation } from "@tanstack/react-query";
import { Attention } from "@/components/attention";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { jobRunSchema, type JobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";
import { useReplyAddress, type Draft, type NewestRevision } from "../reply-api";
import { checkWords, OUTCOME_WORDS } from "../wording";

interface VerificationResultProps {
  threadId: string;
  draft: Draft;
  label: string;
  checking: boolean;
  /** False while the thread's text is missing, which the check needs. */
  mayCheck: boolean;
}

/** What the independent check found in the newest version, and the list of our own rules. */
export function VerificationResult(props: VerificationResultProps) {
  const { threadId, draft, label, checking, mayCheck } = props;
  const { can } = useOrganization();
  const { reply: path, refresh } = useReplyAddress(threadId);
  const { verification, check } = draft.revision;
  const again = useMutation<JobRun, ApiError>({
    mutationFn: () => api.post(`${path}/drafts/${draft.id}/verify`, jobRunSchema),
    onSettled: refresh,
  });
  const settled = verification?.is_current && verification.result.outcome !== "not_checked";

  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <Verdict verification={verification} checking={checking} />
      {can("edit_drafts") && mayCheck && !settled && !checking && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Check now: ${label}`}
            loading={again.isPending}
            onClick={() => again.mutate()}
          >
            Check now
          </Button>
        </div>
      )}
      {again.error && <Notice tone="danger">{describeError(again.error)}</Notice>}
      {check && <Checklist check={check} />}
    </div>
  );
}

function Verdict({
  verification,
  checking,
}: Pick<NewestRevision, "verification"> & { checking: boolean }) {
  if (!verification) {
    return checking ? null : <p className="text-muted">This version was not checked yet.</p>;
  }
  const { outcome, failed_checks: failed } = verification.result;
  const { label, tone, meaning } = OUTCOME_WORDS[outcome];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">Check</h4>
        <Badge tone={tone}>{label}</Badge>
        <span className="text-muted">{meaning}</span>
      </div>
      {!verification.is_current && (
        <Attention>
          <p>
            The rules, the poster, the thread or your knowledge base changed since this check. It no
            longer counts: check again.
          </p>
        </Attention>
      )}
      {failed.length > 0 && (
        <ul className="flex flex-col gap-3">
          {failed.map(({ check, outcome: result, reason, sentences }, index) => (
            <li key={index} className="flex flex-col items-start gap-1 wrap-anywhere">
              <span className="flex flex-wrap items-center gap-2 font-medium">
                {checkWords(check)}
                {result === "blocked" && <Badge tone="danger">Must be fixed</Badge>}
              </span>
              <span>{reason}</span>
              {sentences.map((sentence, position) => (
                <q key={position} className="text-muted">
                  {sentence}
                </q>
              ))}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const MARKS = {
  pass: { label: "OK", tone: "success" },
  needs_revision: { label: "Look at it", tone: "warning" },
  blocked: { label: "Must be fixed", tone: "danger" },
} as const;

/** Our own rules under the policy and poster of this moment, passed ones too. */
function Checklist({ check }: { check: NonNullable<NewestRevision["check"]> }) {
  const passed = check.results.filter(({ status }) => status === "pass").length;
  return (
    <details>
      <summary className="focus-ring cursor-pointer rounded-small font-medium">
        Rules checklist: {passed} of {check.results.length} passed, {check.word_count} words
      </summary>
      <ul className="mt-2 flex flex-col gap-2">
        {check.results.map(({ check: name, status, message }) => (
          <li key={name} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 wrap-anywhere">
            <Badge tone={MARKS[status].tone}>{MARKS[status].label}</Badge>
            <span className="font-medium">{checkWords(name)}</span>
            <span className="text-muted">{message}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
