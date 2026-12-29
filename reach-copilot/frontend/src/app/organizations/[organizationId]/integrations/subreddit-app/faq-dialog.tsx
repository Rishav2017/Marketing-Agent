"use client";

import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api/client";
import { asSentence, describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { faqSchema, MAX_PHRASINGS, type Faq } from "./data";

/** Writes a new answer, or changes the given one. */
export function FaqDialog({
  faq,
  onClose,
  onSaved,
}: {
  faq: Faq | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { apiPath } = useOrganization();
  const [question, setQuestion] = useState(faq?.question ?? "");
  const [phrasings, setPhrasings] = useState(faq?.phrasings.join("\n") ?? "");
  const [answer, setAnswer] = useState(faq?.answer ?? "");

  const save = useMutation({
    mutationFn: () => {
      const body = {
        question,
        phrasings: phrasings.split("\n").filter((line) => line.trim()),
        answer,
      };
      const path = apiPath("/subreddit-app/faqs");
      return faq
        ? api.put(`${path}/${faq.id}`, faqSchema, { ...body, version: faq.version })
        : api.post(path, faqSchema, body);
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });

  const fields = save.error instanceof ApiError ? save.error.fields : [];
  const errorOf = (name: string) => {
    const problem = fields.find(({ field }) => field === name || field.startsWith(`${name}.`));
    return problem && asSentence(problem.message);
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={faq ? "Edit answer" : "Add answer"}
      description="The app posts the answer word for word, after you approve it."
    >
      <form noValidate className="flex flex-col gap-4" onSubmit={submit}>
        <FormField label="Question" error={errorOf("question")}>
          <Input value={question} onChange={(event) => setQuestion(event.target.value)} />
        </FormField>
        <FormField
          label="Other ways to ask it"
          optional
          hint={`One on each line, at most ${MAX_PHRASINGS}. The app compares words, so these help it find the answer.`}
          error={errorOf("phrasings")}
        >
          <Textarea
            rows={3}
            value={phrasings}
            onChange={(event) => setPhrasings(event.target.value)}
          />
        </FormField>
        <FormField
          label="Answer"
          hint="No links or usernames. Reddit's rules do not let the app post links without its permission."
          error={errorOf("answer")}
        >
          <Textarea rows={6} value={answer} onChange={(event) => setAnswer(event.target.value)} />
        </FormField>
        {save.error instanceof ApiError && fields.length === 0 && (
          <Notice tone="danger">{describeError(save.error)}</Notice>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
