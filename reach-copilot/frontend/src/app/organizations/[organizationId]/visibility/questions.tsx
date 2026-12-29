"use client";

import { useMutation } from "@tanstack/react-query";
import { MoreHorizontal, Pause, Pencil, Play, Sparkles, Trash2 } from "lucide-react";
import { useState, type SyntheticEvent } from "react";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { DropdownMenu, MenuItem, MenuSeparator } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useAnnounceResults } from "@/lib/announce";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import {
  addedSchema,
  explain,
  MAX_QUESTION_LENGTH,
  MAX_QUESTIONS,
  plural,
  questionSchema,
  requestId,
  suggestionsSchema,
  useQuestions,
  useRefresh,
  type Question,
} from "./data";

function useAdd(onAdded: () => void) {
  const { apiPath } = useOrganization();
  const refresh = useRefresh();
  const toast = useToast();
  return useMutation({
    mutationFn: (items: string[]) =>
      api.post(apiPath("/visibility/questions"), addedSchema, { items }),
    onSuccess: async ({ added, already_present: known }) => {
      toast({
        tone: added.length > 0 ? "success" : "neutral",
        title:
          added.length > 0 ? `${plural(added.length, "question")} added` : "Nothing new to add",
        description:
          known > 0
            ? `${plural(known, "question was", "questions were")} already in the list.`
            : undefined,
      });
      onAdded();
      await refresh("questions");
    },
  });
}

export function Questions() {
  const { can } = useOrganization();
  const mayManage = can("manage_discovery");
  const { data, error, refetch, isFetching } = useQuestions();
  const [search, setSearch] = useState("");
  const found = (data?.items ?? []).filter(({ text }) =>
    text.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  useAnnounceResults(data && found.length, search.trim());

  if (!data) {
    return error ? (
      <ErrorState
        title="The questions could not be loaded"
        description={explain(error)}
        requestId={requestId(error)}
        onRetry={() => void refetch()}
        retrying={isFetching}
      />
    ) : (
      <Loading label="Loading questions">
        <div className="flex flex-col gap-3">
          {[1, 2, 3, 4].map((row) => (
            <Skeleton key={row} className="h-10 w-full" />
          ))}
        </div>
      </Loading>
    );
  }

  const { items, total } = data;
  const active = items.filter((question) => question.active).length;
  return (
    <div className="flex flex-col gap-6">
      {mayManage && <AddQuestions room={MAX_QUESTIONS - total} />}
      <Card
        title="Buyer questions"
        description={`${total} of ${MAX_QUESTIONS} used, ${active} asked each week.`}
      >
        {total === 0 ? (
          <EmptyState
            title="No questions yet"
            description={
              mayManage
                ? "Add what a buyer would ask an AI assistant before choosing a product, or ask for suggestions."
                : "Someone who manages discovery in your organization can add them."
            }
          />
        ) : (
          <>
            {total > 5 && (
              <FormField label="Search questions">
                <Input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </FormField>
            )}
            {found.length === 0 ? (
              <p className="py-4 text-muted">No question contains this text.</p>
            ) : (
              <ul className="divide-y divide-line border-y border-line">
                {found.map((question) => (
                  <QuestionRow key={question.id} question={question} mayManage={mayManage} />
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

function AddQuestions({ room }: { room: number }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string>();
  const add = useAdd(() => setText(""));

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const items = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const tooLong = items.findIndex((item) => item.length > MAX_QUESTION_LENGTH);
    if (items.length === 0) setProblem("Enter a question.");
    else if (items.length > MAX_QUESTIONS) setProblem(`Add at most ${MAX_QUESTIONS} at once.`);
    else if (tooLong !== -1)
      setProblem(`Question ${tooLong + 1} is too long. Use at most ${MAX_QUESTION_LENGTH} characters.`);
    else {
      setProblem(undefined);
      add.mutate(items);
    }
  }

  return (
    <Card
      title="Add questions"
      description="Leave out your own name: it would decide the answer."
      actions={<Suggest room={room} />}
    >
      {room <= 0 ? (
        <p className="text-muted">The list is full. Remove a question to add another.</p>
      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col items-start gap-4">
          <div className="w-full">
            <FormField
              label="New questions"
              hint={`One on each line. There is room for ${room} more.`}
              error={problem ?? (add.error ? explain(add.error) : undefined)}
            >
              <Textarea
                rows={3}
                value={text}
                placeholder="What is the best tool for tracking customer feedback?"
                onChange={(event) => setText(event.target.value)}
              />
            </FormField>
          </div>
          <Button type="submit" loading={add.isPending}>
            Add
          </Button>
        </form>
      )}
    </Card>
  );
}

function Suggest({ room }: { room: number }) {
  const { apiPath } = useOrganization();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const suggest = useMutation({
    mutationFn: () =>
      api.post(apiPath("/visibility/questions/suggest"), suggestionsSchema),
    onMutate: () => setPicked(new Set()),
  });
  const add = useAdd(() => setOpen(false));
  const questions = suggest.data?.questions ?? [];
  const tooMany = picked.size > room;

  function ask() {
    add.reset();
    setOpen(true);
    suggest.mutate();
  }

  return (
    <>
      <Button variant="secondary" size="sm" disabled={room <= 0} onClick={ask}>
        <Sparkles aria-hidden className="size-4" />
        Suggest questions
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Suggested questions"
        description="Written by AI from your confirmed profile. Nothing is saved until you add it."
        actions={
          <>
            <DialogClose>
              <Button variant="secondary">Cancel</Button>
            </DialogClose>
            <Button
              disabled={picked.size === 0 || tooMany || suggest.isPending}
              loading={add.isPending}
              onClick={() => add.mutate([...picked])}
            >
              {picked.size === 0 ? "Add" : `Add ${picked.size}`}
            </Button>
          </>
        }
      >
        {suggest.isPending ? (
          <Loading label="Writing suggestions">
            <p aria-hidden className="mb-3 text-muted">
              Writing suggestions. This can take a minute.
            </p>
            <div className="flex flex-col gap-3">
              {[1, 2, 3, 4].map((row) => (
                <Skeleton key={row} className="h-5 w-full" />
              ))}
            </div>
          </Loading>
        ) : suggest.error ? (
          <ErrorState
            title="No suggestions"
            description={explain(suggest.error)}
            requestId={requestId(suggest.error)}
            onRetry={() => suggest.mutate()}
          />
        ) : questions.length === 0 ? (
          <p className="text-muted">
            There was nothing new to suggest. Your list may already cover your profile.
          </p>
        ) : (
          <div role="group" aria-label="Suggested questions" className="flex flex-col gap-3">
            {questions.map((question) => (
              <Checkbox
                key={question}
                label={question}
                checked={picked.has(question)}
                onCheckedChange={(checked) =>
                  setPicked((before) => {
                    const after = new Set(before);
                    if (checked) after.add(question);
                    else after.delete(question);
                    return after;
                  })
                }
              />
            ))}
          </div>
        )}
        {tooMany && (
          <Notice tone="danger">There is only room for {plural(room, "more question", "more questions")}.</Notice>
        )}
        {add.error && <Notice tone="danger">{explain(add.error)}</Notice>}
      </Dialog>
    </>
  );
}

function QuestionRow({ question, mayManage }: { question: Question; mayManage: boolean }) {
  const { apiPath } = useOrganization();
  const refresh = useRefresh();
  const toast = useToast();
  const [dialog, setDialog] = useState<"edit" | "remove" | null>(null);
  const path = apiPath(`/visibility/questions/${question.id}`);

  const pause = useMutation({
    mutationFn: () => api.patch(path, questionSchema, { active: !question.active }),
    onSuccess: async ({ active }) => {
      toast({ tone: "success", title: active ? "Question resumed" : "Question paused" });
      await refresh("questions");
    },
    onError: (error) =>
      toast({ tone: "error", title: "The question was not changed", description: explain(error) }),
  });

  return (
    <li className="flex items-center justify-between gap-3 py-2.5">
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="wrap-anywhere">{question.text}</span>
        {!question.active && <Badge>Paused</Badge>}
      </span>
      {mayManage && (
        <>
          <DropdownMenu
            align="end"
            trigger={
              <IconButton
                label={`Actions for: ${question.text}`}
                icon={<MoreHorizontal aria-hidden />}
                disabled={pause.isPending}
              />
            }
          >
            <MenuItem icon={<Pencil aria-hidden />} onClick={() => setDialog("edit")}>
              Edit
            </MenuItem>
            <MenuItem
              icon={question.active ? <Pause aria-hidden /> : <Play aria-hidden />}
              onClick={() => pause.mutate()}
            >
              {question.active ? "Pause" : "Resume"}
            </MenuItem>
            <MenuSeparator />
            <MenuItem danger icon={<Trash2 aria-hidden />} onClick={() => setDialog("remove")}>
              Remove
            </MenuItem>
          </DropdownMenu>
          {dialog === "edit" && (
            <EditQuestion question={question} path={path} onClose={() => setDialog(null)} />
          )}
          {dialog === "remove" && (
            <RemoveQuestion question={question} path={path} onClose={() => setDialog(null)} />
          )}
        </>
      )}
    </li>
  );
}

interface QuestionDialogProps {
  question: Question;
  path: `/${string}`;
  onClose: () => void;
}

function EditQuestion({ question, path, onClose }: QuestionDialogProps) {
  const refresh = useRefresh();
  const toast = useToast();
  const [text, setText] = useState(question.text);
  const save = useMutation({
    mutationFn: () => api.patch(path, questionSchema, { text }),
    onSuccess: async () => {
      toast({ tone: "success", title: "Question saved" });
      onClose();
      await refresh("questions");
    },
  });
  const tooLong = text.trim().length > MAX_QUESTION_LENGTH;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Edit question"
      description="A changed question counts as a new one. Answers to the old wording stay as they are."
    >
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <FormField
          label="Question"
          error={
            tooLong
              ? `Use at most ${MAX_QUESTION_LENGTH} characters.`
              : save.error
                ? explain(save.error)
                : undefined
          }
        >
          <Textarea rows={3} value={text} onChange={(event) => setText(event.target.value)} />
        </FormField>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            loading={save.isPending}
            disabled={!text.trim() || tooLong || text.trim() === question.text}
          >
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RemoveQuestion({ question, path, onClose }: QuestionDialogProps) {
  const refresh = useRefresh();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: () => api.delete(path, z.undefined()),
    onSuccess: async () => {
      toast({ tone: "success", title: "Question removed" });
      onClose();
      await refresh("questions");
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Remove this question?"
      description="It will not be asked again. Answers that were already collected stay in your results."
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            Remove
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">{question.text}</p>
      {remove.error && <Notice tone="danger">{explain(remove.error)}</Notice>}
    </Dialog>
  );
}
