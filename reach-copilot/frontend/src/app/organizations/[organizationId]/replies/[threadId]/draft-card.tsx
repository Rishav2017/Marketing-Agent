import { useMutation } from "@tanstack/react-query";
import { Attention } from "@/components/attention";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, MenuItem, MenuSection } from "@/components/ui/dropdown-menu";
import { Notice } from "@/components/ui/notice";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { formatDate } from "@/lib/format-date";
import { jobRunSchema, type JobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";
import { useReplyAddress, type Draft, type DraftKind, type Reply, type Workflow } from "../reply-api";
import { CHANGE_WORDS, KIND_WORDS, STATE_WORDS } from "../wording";
import { SubmitDraft } from "./approval";
import { DraftEditor, type OpenText } from "./draft-editor";
import { DraftText } from "./draft-text";
import { JobProgress } from "./job-progress";
import { isActive } from "./use-followed-run";
import { VerificationResult } from "./verification-result";
import { VersionHistory } from "./version-history";

interface DraftCardProps {
  threadId: string;
  kind: DraftKind;
  /** Missing for an own draft that nobody has started. */
  draft: Draft | undefined;
  reply: Reply;
  workflow: Workflow | undefined;
  run: JobRun | undefined;
  aiIsWriting: boolean;
  openText: OpenText | undefined;
  onOpenText: (text: OpenText | undefined) => void;
}

export function DraftCard(props: DraftCardProps) {
  const { threadId, kind, draft, reply, workflow, run, openText, onOpenText } = props;
  const { can } = useOrganization();
  const { label, description } = KIND_WORDS[kind];
  const editor = openText && (
    <DraftEditor
      threadId={threadId}
      draft={draft}
      open={openText}
      onOpenText={onOpenText}
      limits={reply.limits}
    />
  );
  if (!draft) {
    return (
      <Card title={label} titleAs="h3" description="Write the reply yourself, without the AI.">
        {editor ?? (
          <div>
            <Button
              variant="secondary"
              onClick={() => onOpenText({ what: "reply", text: "", original: "", basedOn: 0 })}
            >
              Write your own reply
            </Button>
          </div>
        )}
      </Card>
    );
  }

  const { revision } = draft;
  const step = workflow?.drafts.find(({ draft_id: id }) => id === draft.id);
  const current = workflow?.current;
  const isSubmitted =
    current?.draft_id === draft.id && ["pending", "approved"].includes(current.status);
  return (
    <Card
      title={label}
      titleAs="h3"
      description={description}
      actions={
        step && <Badge tone={STATE_WORDS[step.state].tone}>{STATE_WORDS[step.state].label}</Badge>
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-small wrap-anywhere text-muted">
          Version {revision.number} · {CHANGE_WORDS[revision.change]} ·{" "}
          {formatDate(revision.created_at)}
        </p>
        <VersionHistory threadId={threadId} draftId={draft.id} label={label} />
      </div>
      {openText?.what !== "reply" &&
        (revision.text === null ? (
          <p className="text-muted">
            This text was deleted together with the thread&apos;s text, which it repeated.
          </p>
        ) : (
          <DraftText text={revision.text} sources={revision.sources} passages={reply.passages} />
        ))}
      {revision.text !== null && openText?.what !== "reply" && (
        <CopyHint current={isSubmitted ? current : undefined} />
      )}
      {isSubmitted && can("edit_drafts") && (
        <Attention>
          <p>This draft is submitted or approved. A new version, also one by the AI, ends that.</p>
        </Attention>
      )}
      {editor ?? <Actions {...props} draft={draft} label={label} />}
      <JobProgress run={run} />
      {revision.text !== null && openText?.what !== "reply" && (
        <VerificationResult
          threadId={threadId}
          draft={draft}
          label={label}
          checking={isActive(run)}
          mayCheck={!reply.missing.some((item) => item.code === "thread_text")}
        />
      )}
      {step && !current && !openText && !isActive(run) && revision.text !== null && (
        <SubmitDraft
          threadId={threadId}
          draft={draft}
          label={label}
          blockers={step.blocked_by.map(({ message }) => message)}
        />
      )}
    </Card>
  );
}

/** Only the approved text can be copied, so that nothing unapproved is ever posted. */
function CopyHint({ current }: { current: Workflow["current"] | undefined }) {
  return (
    <p className="text-small text-muted">
      {current?.status === "approved"
        ? "Approved. Its publisher can copy it under Approval."
        : "Its publisher can copy it once it is approved."}
    </p>
  );
}

type Rewrite =
  | { action: "regenerate" | "shorten" | "expand" }
  | { action: "change_tone"; tone: "friendly" | "casual" | "professional" | "direct" };

const REWRITES = [
  { action: "regenerate", label: "Write it anew" },
  { action: "shorten", label: "Shorten" },
  { action: "expand", label: "Expand" },
] as const;

const TONES = [
  { tone: "friendly", label: "Friendly" },
  { tone: "casual", label: "Casual" },
  { tone: "professional", label: "Professional" },
  { tone: "direct", label: "Direct" },
] as const;

type ActionsProps = DraftCardProps & { draft: Draft; label: string };

function Actions({ threadId, draft, label, reply, aiIsWriting, onOpenText }: ActionsProps) {
  const { can } = useOrganization();
  const { reply: path, refresh } = useReplyAddress(threadId);
  const { number, text } = draft.revision;
  const rewrite = useMutation<JobRun, ApiError, Rewrite>({
    mutationFn: (body) =>
      api.post(`${path}/drafts/${draft.id}/rewrite`, jobRunSchema, { ...body, based_on: number }),
    onSettled: refresh,
  });

  if (!can("edit_drafts") || text === null) return null;
  if (reply.missing.some((item) => item.stops_writing)) return null;
  const aiMayWrite = reply.missing.length === 0 && reply.findings !== null;
  const open = (what: OpenText["what"], start: string) => () => {
    rewrite.reset();
    onOpenText({ what, text: start, original: start, basedOn: number });
  };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Edit: ${label}`}
          disabled={rewrite.isPending}
          onClick={open("reply", text)}
        >
          Edit
        </Button>
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Add your experience: ${label}`}
          disabled={rewrite.isPending}
          onClick={open("experience", "")}
        >
          Add your experience
        </Button>
        {aiMayWrite && (
          <DropdownMenu
            trigger={
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Rewrite with AI: ${label}`}
                loading={rewrite.isPending}
                disabled={aiIsWriting}
              >
                Rewrite with AI
              </Button>
            }
          >
            {REWRITES.map(({ action, label: words }) => (
              <MenuItem key={action} onClick={() => rewrite.mutate({ action })}>
                {words}
              </MenuItem>
            ))}
            <MenuSection label="Change the tone">
              {TONES.map(({ tone, label: words }) => (
                <MenuItem key={tone} onClick={() => rewrite.mutate({ action: "change_tone", tone })}>
                  {words}
                </MenuItem>
              ))}
            </MenuSection>
          </DropdownMenu>
        )}
      </div>
      {rewrite.error && (
        <Notice tone="danger">
          {rewrite.error.code === "draft_changed"
            ? "Someone saved a newer version, which is shown now. Nothing was rewritten."
            : describeError(rewrite.error)}
        </Notice>
      )}
    </>
  );
}
