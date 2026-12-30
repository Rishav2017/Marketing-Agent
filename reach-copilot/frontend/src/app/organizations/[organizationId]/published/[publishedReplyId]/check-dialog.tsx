import { useQueryClient } from "@tanstack/react-query";
import { Controller } from "react-hook-form";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { useApiForm } from "@/lib/use-api-form";
import { checkSchema, usePublishedAddress, type PublishedDetails } from "../published-api";

const OPTIONS = [
  { value: "live", label: "Live: everyone can see it" },
  { value: "removed", label: "Removed by a moderator or a filter" },
  { value: "locked", label: "Locked: nobody can answer it" },
  { value: "deleted", label: "Deleted by its author" },
  { value: "unknown", label: "Unknown: I could not tell" },
];

const schema = z.object({
  status: z.string().min(1, "Choose what you saw."),
  upvotes: z
    .string()
    .trim()
    .regex(/^(-?\d{1,7})?$/, "Enter a whole number, such as 12."),
  checked_at: z.string().min(1, "Choose the day you looked."),
});

/** The day on this person's calendar, as a date input writes it. */
export function dayOf(moment: Date) {
  const two = (number: number) => String(number).padStart(2, "0");
  return `${moment.getFullYear()}-${two(moment.getMonth() + 1)}-${two(moment.getDate())}`;
}

/** An earlier day counts as its noon, but never as a time before the reply was there. */
export function momentOf(day: string, publishedAt: string, now = new Date()) {
  if (day === dayOf(now)) return null; // The server takes its own time.
  const published = new Date(publishedAt);
  const noon = new Date(`${day}T12:00:00`);
  return (day === dayOf(published) && noon < published ? published : noon).toISOString();
}

/** Asks what the person saw on Reddit. We never look ourselves. */
export function CheckDialog({ reply, onClose }: { reply: PublishedDetails; onClose: () => void }) {
  const { queryKey, path } = usePublishedAddress();
  const client = useQueryClient();
  const toast = useToast();
  const today = dayOf(new Date());
  const { control, register, submit, problem, formState } = useApiForm(schema, {
    defaultValues: { status: "", upvotes: "", checked_at: today },
    fieldsOf: ({ code, message, fields }) => {
      if (code === "invalid_upvotes") return [{ field: "upvotes", message }];
      if (code === "check_in_the_future" || code === "check_before_publishing")
        return [{ field: "checked_at", message }];
      return fields;
    },
  });
  const { errors, isSubmitting } = formState;

  const send = submit(async ({ status, upvotes, checked_at: day }) => {
    await api.post(`${path}/${reply.id}/checks`, checkSchema, {
      status,
      upvotes: upvotes === "" ? null : Number(upvotes),
      checked_at: momentOf(day, reply.published_at),
    });
    toast({ tone: "success", title: "Status saved" });
    onClose();
    await client.invalidateQueries({ queryKey });
  });

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title="Update status"
      description="Open the reply on Reddit and enter what you see. Look while signed out: a removed reply can still look normal to its author."
    >
      <form noValidate className="flex flex-col gap-4" onSubmit={send}>
        <Controller
          control={control}
          name="status"
          render={({ field: { onChange, value, ...field } }) => (
            <FormField label="Status" error={errors.status?.message}>
              <Select {...field} options={OPTIONS} value={value || null} onValueChange={onChange} />
            </FormField>
          )}
        />
        <FormField
          label="Upvotes"
          optional
          hint="The number next to the reply."
          error={errors.upvotes?.message}
        >
          <Input inputMode="text" autoComplete="off" {...register("upvotes")} />
        </FormField>
        <FormField label="Day you looked" error={errors.checked_at?.message}>
          <Input
            type="date"
            min={dayOf(new Date(reply.published_at))}
            max={today}
            {...register("checked_at")}
          />
        </FormField>
        <FormProblem error={problem} />
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <Button type="submit" loading={isSubmitting}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
