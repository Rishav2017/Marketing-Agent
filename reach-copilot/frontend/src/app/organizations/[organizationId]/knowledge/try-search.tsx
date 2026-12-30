"use client";

import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { api, type ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { foundSchema, MAX_QUESTION_LENGTH, useSourcesAddress, type Found } from "./knowledge-api";
import { PassageText } from "./passage-text";

export function TrySearch() {
  const { path } = useSourcesAddress();
  const [question, setQuestion] = useState("");
  const [problem, setProblem] = useState<string>();
  const search = useMutation<Found, ApiError, string>({
    mutationFn: (text) => api.post(`${path}/search`, foundSchema, { question: text }),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = question.trim();
    setProblem(text ? undefined : "Enter a question.");
    if (text && !search.isPending) search.mutate(text);
  }

  return (
    <Card
      title="Try a search"
      description="See which passages the AI would be given for a question from a thread."
    >
      <form noValidate aria-label="Try a search" onSubmit={submit} className="flex flex-col gap-3">
        <FormField label="Question" error={problem}>
          <Input
            maxLength={MAX_QUESTION_LENGTH}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />
        </FormField>
        <div>
          <Button type="submit" variant="secondary" loading={search.isPending}>
            Search
          </Button>
        </div>
      </form>
      {search.error && <Notice tone="danger">{describeError(search.error)}</Notice>}
      {search.data && (
        <section aria-label="Results" className="flex flex-col gap-3">
          <p role="status" className="text-muted">
            {search.data.passages.length === 0
              ? `Nothing was found for "${search.variables}". Only sources that are ready can be found.`
              : `The closest passages for "${search.variables}", best first. Check that they really answer it: if they do not, the AI leaves the fact out.`}
          </p>
          <ol className="flex flex-col divide-y divide-line">
            {search.data.passages.map((passage, index) => (
              <li key={index} className="flex flex-col gap-1 py-3">
                <span className="font-medium wrap-anywhere">{passage.source_name}</span>
                <PassageText passage={passage} />
              </li>
            ))}
          </ol>
        </section>
      )}
    </Card>
  );
}
