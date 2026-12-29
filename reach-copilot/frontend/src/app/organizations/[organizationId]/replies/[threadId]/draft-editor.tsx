import { useMutation } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { Attention } from "@/components/attention";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Notice } from "@/components/ui/notice";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import {
  MAX_EXPERIENCE,
  MAX_REPLY,
  savedSchema,
  useReplyAddress,
  type Draft,
  type Reply,
} from "../reply-api";
import { countWords } from "./count-words";

/** A text somebody is typing for one draft. */
export interface OpenText {
  /** The whole reply, or only the person's own experience, which the server puts in its place. */
  what: "reply" | "experience";
  text: string;
  /** What it started from. */
  original: string;
  /** The version it changes. 0 for a draft that does not exist yet. */
  basedOn: number;
}

export function isUnsaved({ text, original }: OpenText) {
  return text !== original;
}

/** The refusals that mean somebody else was faster. The newer version is then shown. */
const CHANGED = ["draft_changed", "already_started"];

interface DraftEditorProps {
  threadId: string;
  draft: Draft | undefined;
  open: OpenText;
  onOpenText: (text: OpenText | undefined) => void;
  limits: Reply["limits"];
}

export function DraftEditor({ threadId, draft, open, onOpenText, limits }: DraftEditorProps) {
  const { reply: path, refresh } = useReplyAddress(threadId);
  const toast = useToast();
  const { what, text, basedOn } = open;
  const save = useMutation<{ revision: { number: number } }, ApiError>({
    mutationFn: () => {
      if (!draft) return api.post(`${path}/drafts`, savedSchema, { text });
      const change = what === "reply" ? "revisions" : "experience";
      return api.post(`${path}/drafts/${draft.id}/${change}`, savedSchema, {
        text,
        based_on: basedOn,
      });
    },
    onSuccess: async ({ revision }) => {
      await refresh();
      onOpenText(undefined);
      toast({ tone: "success", title: `Version ${revision.number} is saved and being checked` });
    },
    onError: ({ code }) => {
      if (CHANGED.includes(code)) return refresh();
    },
  });

  const now = draft?.revision;
  const conflict = !save.isPending && now !== undefined && now.number !== basedOn;
  const isReply = what === "reply";
  const words = countWords(text);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (text.trim() && !conflict) save.mutate();
  }

  function discard() {
    if (!isUnsaved(open) || window.confirm("Discard the text you typed?")) onOpenText(undefined);
  }

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4">
      {conflict && (
        <Attention>
          <p className="font-medium">
            {now.created_by_email ?? "Someone"} saved version {now.number} while you were writing.
          </p>
          <p>Nothing was overwritten. Compare both, then decide.</p>
          {isReply && (
            <div
              role="region"
              aria-label={`Version ${now.number}`}
              tabIndex={0}
              className="focus-ring max-h-60 overflow-y-auto rounded-control bg-surface p-3 whitespace-pre-wrap text-ink"
            >
              {now.text ?? "Its text was deleted."}
            </div>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                save.reset();
                onOpenText({ ...open, basedOn: now.number });
              }}
            >
              Keep my text
            </Button>
            <Button variant="secondary" size="sm" onClick={() => onOpenText(undefined)}>
              Discard mine
            </Button>
          </div>
        </Attention>
      )}
      <FormField
        label={isReply ? "Reply" : "Your own experience"}
        hint={
          isReply
            ? `${words} ${words === 1 ? "word" : "words"}. Aim for ${limits.min_words} to ${limits.max_words}, as plain text.`
            : "Only what really happened to you. It goes into the reply word for word, and no AI rewrites it."
        }
      >
        <Textarea
          rows={isReply ? 14 : 5}
          maxLength={isReply ? MAX_REPLY : MAX_EXPERIENCE}
          autoFocus
          disabled={save.isPending}
          value={text}
          onChange={(event) => onOpenText({ ...open, text: event.target.value })}
        />
      </FormField>
      {save.error && !CHANGED.includes(save.error.code) && (
        <Notice tone="danger">
          <p>{describeError(save.error)}</p>
          {save.error.fields.map(({ field, message }) => (
            <p key={field}>{message}</p>
          ))}
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          loading={save.isPending}
          disabled={conflict || !text.trim() || !isUnsaved(open)}
        >
          Save and check
        </Button>
        <Button variant="ghost" disabled={save.isPending} onClick={discard}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
