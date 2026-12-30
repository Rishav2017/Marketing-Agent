"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";
import { threadSchema, useRefreshThreads, useThreadsAddress } from "./thread-api";

const newThread = z.object({ url: z.string().trim().min(1, "Paste the thread’s link.") });

/** The refusals of platforms/base.py are about the one input, so they are shown next to it. */
const aboutTheLink = {
  fieldsOf: (error: { status: number | null; message: string }) =>
    error.status === 422 ? [{ field: "url", message: error.message }] : [],
};

export function AddThread() {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setIsOpen(true)}>Add a thread</Button>
      {isOpen && <AddThreadDialog onClose={() => setIsOpen(false)} />}
    </>
  );
}

function AddThreadDialog({ onClose }: { onClose: () => void }) {
  const { pagePath } = useOrganization();
  const { path } = useThreadsAddress();
  const router = useRouter();
  const refresh = useRefreshThreads();
  const toast = useToast();
  const { register, submit, problem, formState } = useApiForm(newThread, {
    defaultValues: { url: "" },
    ...aboutTheLink,
  });
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title="Add a thread"
      description="Found a thread yourself? Paste its Reddit link. We only save the link and never open it."
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={submit(async ({ url }) => {
          const thread = await api.post(path, threadSchema, { url });
          toast({ tone: "success", title: "The thread is in your list" });
          onClose();
          router.push(pagePath(`/opportunities/${thread.id}`));
          await refresh();
        })}
      >
        <FormProblem error={problem} />
        <FormField label="Link to the thread" error={formState.errors.url?.message}>
          <Input inputMode="url" autoComplete="off" {...register("url")} />
        </FormField>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={formState.isSubmitting}>
            Add thread
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
