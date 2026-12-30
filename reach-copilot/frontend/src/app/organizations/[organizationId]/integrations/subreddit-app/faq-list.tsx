"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { faqSchema, MAX_FAQS, type Faq } from "./data";
import { FaqDialog } from "./faq-dialog";

export function FaqList({ faqs, onChanged }: { faqs: Faq[]; onChanged: () => void }) {
  // "new" while adding one.
  const [editing, setEditing] = useState<Faq | "new" | null>(null);
  const full = faqs.length >= MAX_FAQS;
  const add = (
    <Button disabled={full} onClick={() => setEditing("new")}>
      Add answer
    </Button>
  );
  return (
    <Card
      title="Answers"
      description={
        full
          ? `You have all ${MAX_FAQS} answers the app can hold.`
          : "The app posts only answers that a person approved, word for word."
      }
      actions={faqs.length > 0 && add}
    >
      {faqs.length === 0 ? (
        <EmptyState
          titleAs="h3"
          title="No answers yet"
          description="Write down a question people often ask in your subreddit, and its answer."
          action={add}
        />
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {faqs.map((faq) => (
            <FaqRow key={faq.id} faq={faq} onEdit={() => setEditing(faq)} onChanged={onChanged} />
          ))}
        </ul>
      )}
      {editing && (
        <FaqDialog
          faq={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={onChanged}
        />
      )}
    </Card>
  );
}

function FaqRow({
  faq,
  onEdit,
  onChanged,
}: {
  faq: Faq;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const { apiPath } = useOrganization();
  const toast = useToast();
  const path = apiPath(`/subreddit-app/faqs/${faq.id}`);
  const onError = (error: Error) => {
    toast({
      tone: "error",
      title: "Nothing was changed",
      description: error instanceof ApiError ? describeError(error) : undefined,
    });
    // Someone else may have changed it.
    onChanged();
  };
  const approve = useMutation({
    mutationFn: () => api.post(`${path}/approve`, faqSchema, { version: faq.version }),
    onSuccess: () => {
      justApproved.current = true;
      toast({ tone: "success", title: "Answer approved" });
      onChanged();
    },
    onError,
  });
  // The Approve button goes away, so the next one takes over the keyboard focus.
  const editButton = useRef<HTMLButtonElement>(null);
  const justApproved = useRef(false);
  useEffect(() => {
    if (justApproved.current) editButton.current?.focus();
    justApproved.current = false;
  }, [faq.approved_at]);
  const remove = useMutation({
    mutationFn: () => api.delete(path, z.undefined()),
    onSuccess: () => {
      toast({ tone: "success", title: "Answer removed" });
      onChanged();
    },
    onError,
  });

  return (
    <li className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 font-medium wrap-anywhere">{faq.question}</h3>
        <Badge tone={faq.approved_at ? "success" : "warning"}>
          {faq.approved_at ? "Approved" : "Not approved"}
        </Badge>
      </div>
      {faq.phrasings.length > 0 && (
        <p className="text-small text-muted wrap-anywhere">Also asked as: {faq.phrasings.join(" · ")}</p>
      )}
      <p className="wrap-anywhere whitespace-pre-line">{faq.answer}</p>
      <div className="flex flex-wrap gap-2">
        {!faq.approved_at && (
          <Button
            size="sm"
            loading={approve.isPending}
            onClick={() => approve.mutate()}
            aria-label={`Approve the answer to: ${faq.question}`}
          >
            Approve
          </Button>
        )}
        <Button
          ref={editButton}
          size="sm"
          variant="secondary"
          onClick={onEdit}
          aria-label={`Edit the answer to: ${faq.question}`}
        >
          Edit
        </Button>
        <Dialog
          trigger={
            <Button
              size="sm"
              variant="secondary"
              loading={remove.isPending}
              aria-label={`Remove the answer to: ${faq.question}`}
            >
              Remove
            </Button>
          }
          title="Remove this answer?"
          description="An installed app keeps it until a moderator loads the answers again."
          actions={
            <>
              <DialogClose>
                <Button variant="secondary">Keep it</Button>
              </DialogClose>
              <DialogClose>
                <Button variant="danger" onClick={() => remove.mutate()}>
                  Remove
                </Button>
              </DialogClose>
            </>
          }
        />
      </div>
    </li>
  );
}
