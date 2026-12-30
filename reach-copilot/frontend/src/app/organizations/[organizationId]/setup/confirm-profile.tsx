import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { api, type ApiError } from "@/lib/api/client";
import { asSentence, describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { useUnsavedWarning } from "@/lib/use-unsaved-warning";
import { productView, type Saved, type Suggestion } from "./data";
import {
  confirmationBody,
  makeDraft,
  problemsFrom,
  type Draft,
  type DraftItem,
  type Problems,
} from "./draft";
import { DISCOVERY_LISTS, FACT_LISTS, SINGLE_FACTS, type FieldName } from "./fields";
import { ItemList } from "./item-list";
import { ItemRow, OriginBadge } from "./item-row";
import { StepHeading } from "./step-heading";

interface ConfirmProfileProps {
  saved: Saved;
  /** Null when the person enters everything by hand. */
  suggestion: Suggestion | null;
  onDone: () => Promise<void>;
  onStartOver: () => void;
  startingOver: boolean;
  startOverProblem: string | null;
  onLoadLatest: () => void;
}

export function ConfirmProfile({
  saved,
  suggestion,
  onDone,
  onStartOver,
  startingOver,
  startOverProblem,
  onLoadLatest,
}: ConfirmProfileProps) {
  const { apiPath } = useOrganization();
  const [draft, setDraft] = useState<Draft>(() => makeDraft(saved, suggestion));
  const [changed, setChanged] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const screen = useRef<HTMLDivElement>(null);
  useUnsavedWarning(changed);

  const confirm = useMutation<z.infer<typeof productView>, ApiError, Draft>({
    mutationFn: (sent) =>
      api.post(apiPath("/profile-confirmation"), productView, confirmationBody(sent, saved.version)),
    onSuccess: onDone,
    onError: ({ fields }, sent) => setProblems(problemsFrom(fields, sent)),
  });

  useEffect(() => {
    screen.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [problems]);

  function change(next: Draft) {
    setDraft(next);
    setChanged(true);
  }
  function setItems(name: FieldName, items: DraftItem[]) {
    change({ ...draft, items: { ...draft.items, [name]: items } });
  }

  function submit() {
    const names = [draft.items.company_name[0], draft.items.product_name[0]];
    if (names.every(({ text }) => !text.trim())) {
      confirm.reset();
      setProblems({ [names[0].id]: "Enter the name of your company or product." });
      return;
    }
    setProblems({});
    confirm.mutate(draft);
  }

  function startOver() {
    const question = suggestion
      ? "Discard these suggestions and your changes to them?"
      : "Discard your changes?";
    if ((suggestion || changed) && !window.confirm(question)) return;
    onStartOver();
  }

  const exists = saved.version > 0;
  const lists = saved.lists;
  const waiting = suggestion?.result?.profile;
  const error = confirm.error;

  return (
    <div ref={screen} className="flex flex-col gap-5">
      <Card>
        <StepHeading>{suggestion ? "Check what we found" : "Your profile"}</StepHeading>
        <p className="text-muted">
          {suggestion && "Correct, add or remove anything. "}
          {suggestion &&
            exists &&
            "What you saved before is kept, and new suggestions are marked. "}
          Nothing is saved until you press Confirm and save.
        </p>
        {suggestion?.result?.incomplete && (
          <p>There was not enough time to read every page, so some details may be missing.</p>
        )}
        {suggestion?.result && suggestion.result.pages_read.length > 0 && (
          <details>
            <summary className="focus-ring cursor-pointer rounded-small text-muted">
              Pages we read ({suggestion.result.pages_read.length})
            </summary>
            <ul className="mt-1 flex flex-col gap-1 text-small wrap-anywhere">
              {suggestion.result.pages_read.map((address) => (
                <li key={address}>{address}</li>
              ))}
            </ul>
          </details>
        )}
      </Card>

      <Card title="Company and product">
        <FormField
          label="Website"
          optional
          error={problems.website && asSentence(problems.website)}
        >
          <Input
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            value={draft.website}
            onChange={(event) => change({ ...draft, website: event.target.value })}
          />
        </FormField>
        {SINGLE_FACTS.map(({ name, label }) => {
          const [item] = draft.items[name];
          return (
            <ItemRow
              key={item.id}
              item={item}
              label={label}
              name={label.toLowerCase()}
              error={problems[item.id]}
              multiline={name === "description"}
              markNew={exists}
              onChange={(text) => setItems(name, [{ ...item, text }])}
            />
          );
        })}
      </Card>

      <Card title="Product facts" description="Used to judge threads and to write replies.">
        {FACT_LISTS.map(({ name, one, many }) => (
          <ItemList
            key={name}
            title={many}
            one={one}
            items={draft.items[name]}
            problems={problems}
            problem={problems[name]}
            markNew={exists}
            onChange={(items) => setItems(name, items)}
          />
        ))}
      </Card>

      {lists ? (
        <Card title="Where to look" description="Used to find threads worth answering.">
          {DISCOVERY_LISTS.map(({ name, one, many }) => (
            <ItemList
              key={name}
              title={many}
              one={one}
              items={draft.items[name]}
              alreadySaved={lists[name]}
              problems={problems}
              problem={problems[name]}
              markNew={exists}
              onChange={(items) => setItems(name, items)}
            />
          ))}
        </Card>
      ) : (
        <Card
          title="Where to look"
          description="Only an Owner or Researcher can add competitors, keywords, searches and subreddits. You can save everything above."
        >
          {waiting && DISCOVERY_LISTS.some(({ name }) => waiting[name].length > 0) && (
            <>
              <p>These suggestions stay here for them to check:</p>
              {DISCOVERY_LISTS.filter(({ name }) => waiting[name].length > 0).map(
                ({ name, many }) => (
                  <div key={name} className="flex flex-col gap-2">
                    <h3 className="font-semibold">{many}</h3>
                    <ul className="flex flex-col gap-1.5">
                      {waiting[name].map(({ text, origin }) => (
                        <li key={text} className="flex flex-wrap items-center gap-2 wrap-anywhere">
                          <span className="min-w-0">{text}</span>
                          <OriginBadge origin={origin} />
                        </li>
                      ))}
                    </ul>
                  </div>
                ),
              )}
            </>
          )}
        </Card>
      )}

      {error && (
        <Notice tone="danger">
          <p>{describeError(error)}</p>
          {error.code === "profile_changed" && (
            <>
              <p>Loading it removes the changes you made on this page.</p>
              <div>
                <Button variant="secondary" size="sm" onClick={onLoadLatest}>
                  Load the latest version
                </Button>
              </div>
            </>
          )}
        </Notice>
      )}
      {startOverProblem && <Notice tone="danger">{startOverProblem}</Notice>}
      <div className="flex flex-wrap gap-3">
        <Button loading={confirm.isPending} disabled={startingOver} onClick={submit}>
          Confirm and save
        </Button>
        <Button
          variant="ghost"
          loading={startingOver}
          disabled={confirm.isPending}
          onClick={startOver}
        >
          {suggestion ? "Discard suggestions" : "Back"}
        </Button>
      </div>
    </div>
  );
}
