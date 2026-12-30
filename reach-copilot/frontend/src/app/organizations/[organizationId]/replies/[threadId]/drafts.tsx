import { Badge } from "@/components/ui/badge";
import { Tabs } from "@/components/ui/tabs";
import type { JobRun } from "@/lib/job-runs";
import { useOrganization } from "@/lib/organization";
import type { DraftKind, Reply, Workflow } from "../reply-api";
import { KIND_WORDS } from "../wording";
import { DraftCard } from "./draft-card";
import { isUnsaved, type OpenText } from "./draft-editor";
import { useWide } from "./use-wide";

const KINDS = ["answer", "comparison", "own"] as const;

interface DraftsProps {
  threadId: string;
  reply: Reply;
  /** Undefined until it is loaded. */
  workflow: Workflow | undefined;
  runs: Record<DraftKind, JobRun | undefined>;
  aiIsWriting: boolean;
  openTexts: Partial<Record<DraftKind, OpenText>>;
  onOpenText: (kind: DraftKind, text: OpenText | undefined) => void;
}

/** Side by side, or below each other in the Studio's right panel. On small screens in tabs. */
export function Drafts(props: DraftsProps) {
  const { threadId, reply, workflow, runs, aiIsWriting, openTexts, onOpenText } = props;
  const { can } = useOrganization();
  const wide = useWide();
  const mayWrite = can("edit_drafts") && !reply.missing.some((item) => item.stops_writing);
  // An own draft that is still being typed keeps its place, whatever changes meanwhile.
  const shown = KINDS.filter(
    (kind) =>
      reply.drafts.some((draft) => draft.kind === kind) ||
      openTexts[kind] ||
      (kind === "own" && mayWrite),
  );
  const card = (kind: DraftKind) => (
    <DraftCard
      key={kind}
      threadId={threadId}
      kind={kind}
      draft={reply.drafts.find((draft) => draft.kind === kind)}
      reply={reply}
      workflow={workflow}
      run={runs[kind]}
      aiIsWriting={aiIsWriting}
      openText={openTexts[kind]}
      onOpenText={(text) => onOpenText(kind, text)}
    />
  );

  return (
    <section aria-labelledby="drafts" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="drafts" className="text-heading font-semibold">
          Drafts
        </h2>
        <p className="flex flex-wrap items-center gap-2 wrap-anywhere">
          <Badge tone={reply.product_mention.allowed ? "success" : "neutral"}>
            {reply.product_mention.allowed
              ? "The AI may name your product"
              : "The AI does not name your product"}
          </Badge>
          <span className="text-muted">{reply.product_mention.reason}</span>
        </p>
      </div>
      {shown.length === 0 ? (
        <p className="text-muted">There are no drafts yet.</p>
      ) : wide ? (
        <div className="grid items-start gap-6 lg:grid-cols-2 xl:grid-cols-1">{shown.map(card)}</div>
      ) : (
        <Tabs
          label="Drafts"
          tabs={shown.map((kind) => {
            const text = openTexts[kind];
            const unsaved = text && isUnsaved(text);
            return {
              value: kind,
              label: `${KIND_WORDS[kind].label}${unsaved ? " (not saved)" : ""}`,
              content: card(kind),
            };
          })}
        />
      )}
    </section>
  );
}
