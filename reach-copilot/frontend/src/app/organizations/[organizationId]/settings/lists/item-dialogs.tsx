"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";
import { toLines } from "../lines";
import {
  addedItems,
  changedKeys,
  counted,
  itemSchema,
  lists,
  shownText,
  type Item,
  type ListName,
} from "./lists";

const MAX_LINES = 100;

const newItems = z.object({
  items: z
    .string()
    .refine((text) => toLines(text).length > 0, "Enter at least one.")
    .refine((text) => toLines(text).length <= MAX_LINES, `Add at most ${MAX_LINES} at a time.`),
});

function useRefresh(list: ListName) {
  const { id } = useOrganization();
  const client = useQueryClient();
  return () =>
    Promise.all(changedKeys(id, list).map((queryKey) => client.invalidateQueries({ queryKey })));
}

export function AddDialog({ list, onClose }: { list: ListName; onClose: () => void }) {
  const words = lists[list];
  const { apiPath } = useOrganization();
  const refresh = useRefresh(list);
  const toast = useToast();
  const { register, submit, problem, formState } = useApiForm(newItems, {
    defaultValues: { items: "" },
  });

  return (
    <Dialog open onOpenChange={onClose} title={`Add ${words.many}`}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={submit(async ({ items }) => {
          const { added, already_present } = await api.post(apiPath(`/${list}`), addedItems, {
            items: toLines(items),
          });
          toast({
            tone: "success",
            title: added.length ? `Added ${counted(added.length, words)}` : "Nothing new to add",
            description: already_present ? `${already_present} already in the list.` : undefined,
          });
          onClose();
          await refresh();
        })}
      >
        <FormProblem error={problem} />
        <FormField
          label={words.title}
          hint={`One per line, for example “${words.example}”.`}
          error={formState.errors.items?.message}
        >
          <Textarea rows={6} {...register("items")} />
        </FormField>
        <FormButtons submitLabel="Add" busy={formState.isSubmitting} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

const itemText = z.object({ text: z.string().trim().min(1, "Enter some text.") });

export function EditDialog({
  list,
  item,
  onClose,
}: {
  list: ListName;
  item: Item;
  onClose: () => void;
}) {
  const words = lists[list];
  const { apiPath } = useOrganization();
  const refresh = useRefresh(list);
  const toast = useToast();
  const { register, submit, problem, formState } = useApiForm(itemText, {
    defaultValues: { text: item.text },
  });

  return (
    <Dialog open onOpenChange={onClose} title={`Edit ${words.one}`}>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={submit(async (values) => {
          await api.patch(apiPath(`/${list}/${item.id}`), itemSchema, values);
          toast({ tone: "success", title: "Change saved" });
          onClose();
          await refresh();
        })}
      >
        <FormProblem error={problem} />
        <FormField label="Text" error={formState.errors.text?.message}>
          <Input maxLength={words.maxLength} {...register("text")} />
        </FormField>
        <FormButtons submitLabel="Save" busy={formState.isSubmitting} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

export function RemoveDialog({
  list,
  item,
  onClose,
  onRemoved,
}: {
  list: ListName;
  item: Item;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const words = lists[list];
  const { apiPath } = useOrganization();
  const refresh = useRefresh(list);
  const toast = useToast();
  const remove = useMutation({
    mutationFn: () => api.delete(apiPath(`/${list}/${item.id}`), z.undefined()),
    onSuccess: () => {
      toast({ tone: "success", title: `Removed “${shownText(list, item.text)}”` });
      onRemoved();
      onClose();
      void refresh();
    },
  });

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={`Remove this ${words.one}?`}
      description={`“${shownText(list, item.text)}” leaves the list. ${words.removal} Pause it instead to keep it for later.`}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Keep it
          </Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            Remove
          </Button>
        </>
      }
    >
      <FormProblem error={remove.error instanceof ApiError ? remove.error : null} />
    </Dialog>
  );
}

function FormButtons({
  submitLabel,
  busy,
  onCancel,
}: {
  submitLabel: string;
  busy: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="secondary" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" loading={busy}>
        {submitLabel}
      </Button>
    </div>
  );
}
