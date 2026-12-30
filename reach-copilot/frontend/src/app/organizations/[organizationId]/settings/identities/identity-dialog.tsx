"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Controller, useWatch } from "react-hook-form";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { useSession } from "@/lib/auth/session";
import { useOrganization } from "@/lib/organization";
import { useApiForm } from "@/lib/use-api-form";
import { productQuery } from "../profile/product";
import { posterSchema, type Poster } from "./posters";

const required = (message: string) => z.string().trim().min(1, message);
const wholeNumber = z.string().trim().regex(/^(-?\d{1,10})?$/, "Enter a whole number, such as 1200.");

const schema = z.object({
  user_id: required("Choose who will post."),
  name: required("Enter the person's name."),
  job_title: required("Enter their job title."),
  reddit_username: required("Enter the Reddit username."),
  disclosure: required("Write the disclosure statement."),
  age_days: wholeNumber,
  karma: wholeNumber,
});

const memberPage = z.object({
  items: z.array(z.object({ user_id: z.string(), name: z.string(), roles: z.array(z.string()) })),
  total: z.number(),
});

const MEMBERS_PER_REQUEST = 100;

/** Everyone who may post. The backend refuses anyone else. */
function usePublishers(enabled: boolean) {
  const { id, apiPath } = useOrganization();
  return useQuery({
    enabled,
    queryKey: ["organizations", id, "members", "publishers"],
    queryFn: async ({ signal }) => {
      const members: z.infer<typeof memberPage>["items"] = [];
      for (;;) {
        const page = await api.get(apiPath("/members"), memberPage, {
          signal,
          query: { limit: MEMBERS_PER_REQUEST, offset: members.length },
        });
        members.push(...page.items);
        if (page.items.length === 0 || members.length >= page.total) break;
      }
      return members.filter(({ roles }) => roles.includes("owner") || roles.includes("publisher"));
    },
  });
}

const toNumber = (text: string) => (text === "" ? null : Number(text));
const sameUsername = (a: string, b: string) =>
  a.replace(/^\/?(u|user)\//i, "").toLowerCase() === b.toLowerCase();

/** Adds an identity, or edits `poster`. */
export function IdentityDialog({ poster, onClose }: { poster?: Poster; onClose: () => void }) {
  const organization = useOrganization();
  const { id, can, apiPath } = organization;
  const { data: user } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const product = useQuery(productQuery(organization));
  const choosesPerson = !poster && can("manage_team");
  const publishers = usePublishers(choosesPerson);

  const before = {
    user_id: poster ? (poster.user_id ?? "none") : can("publish_replies") ? (user?.id ?? "") : "",
    name: poster?.name ?? "",
    job_title: poster?.job_title ?? "",
    reddit_username: poster?.reddit_username ?? "",
    disclosure: poster?.disclosure ?? "",
    age_days: poster?.account?.age_days?.toString() ?? "",
    karma: poster?.account?.karma?.toString() ?? "",
  };
  const { control, register, submit, problem, formState } = useApiForm(schema, {
    defaultValues: before,
    // The age and karma are sent together, as "account".
    fieldsOf: (error) =>
      error.fields.map(({ field, message }) => ({
        field: field.replace(/^account\./, ""),
        message,
      })),
  });
  const { errors, isSubmitting } = formState;
  // Only the person who posts may enter these.
  const [userId, username] = useWatch({ control, name: ["user_id", "reddit_username"] });
  const isOwn = userId === user?.id;
  const otherAccount =
    poster !== undefined && !sameUsername(username.trim(), poster.reddit_username);
  const employer = product.data?.facts.company_name?.text ?? organization.name;

  async function save({ user_id, age_days, karma, ...texts }: z.infer<typeof schema>) {
    const account = { age_days: toNumber(age_days), karma: toNumber(karma) };
    if (!poster) {
      return api.post(apiPath("/posters"), posterSchema, {
        user_id,
        ...texts,
        ...(isOwn && { account }),
      });
    }
    // Send only what changed, so nobody else's edit is undone.
    const names = ["name", "job_title", "reddit_username", "disclosure"] as const;
    const changed = names.filter((name) => texts[name] !== before[name]);
    const accountChanged = age_days !== before.age_days || karma !== before.karma;
    return api.patch(apiPath(`/posters/${poster.id}`), posterSchema, {
      ...Object.fromEntries(changed.map((name) => [name, texts[name]])),
      ...(isOwn && (accountChanged || otherAccount) && { account }),
    });
  }

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={poster ? `Edit ${poster.name}` : "Add a posting identity"}
      description="Use the person's real name and their own Reddit account."
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={submit(async (values) => {
          const saved = await save(values);
          toast({
            tone: saved.problem ? "neutral" : "success",
            title: `Saved ${saved.name}`,
            description: saved.problem?.message,
          });
          onClose();
          await client.invalidateQueries({ queryKey: ["organizations", id, "posters"] });
        })}
      >
        {choosesPerson && (
          <Controller
            control={control}
            name="user_id"
            render={({ field: { onChange, value, ...field } }) => (
              <FormField
                label="Who will post"
                hint="Owners and publishers can post. Give someone the publisher role on the Team page."
                error={
                  publishers.isError
                    ? "Your team could not be loaded. Close this and try again."
                    : errors.user_id?.message
                }
              >
                <Select
                  {...field}
                  value={value || null}
                  onValueChange={onChange}
                  placeholder={publishers.isPending ? "Loading your team" : "Choose a person"}
                  options={(publishers.data ?? []).map(({ user_id, name }) => ({
                    value: user_id,
                    label: user_id === user?.id ? `${name} (you)` : name,
                  }))}
                />
              </FormField>
            )}
          />
        )}
        <FormField label="Name" error={errors.name?.message}>
          <Input maxLength={200} {...register("name")} />
        </FormField>
        <FormField label="Job title" error={errors.job_title?.message}>
          <Input maxLength={100} {...register("job_title")} />
        </FormField>
        <FormField
          label="Reddit username"
          hint="Only the username. Never a password."
          error={errors.reddit_username?.message}
        >
          <Input
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            {...register("reddit_username")}
          />
        </FormField>
        <FormField
          label="Disclosure statement"
          hint={`Say that you work there, and name the company. For example: “I work at ${employer}, so I’m biased.”`}
          error={errors.disclosure?.message}
        >
          <Textarea rows={2} maxLength={200} {...register("disclosure")} />
        </FormField>
        {isOwn ? (
          <>
            {otherAccount && (
              <p className="text-muted">
                This is a different account, so check its age and karma too.
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                label="Account age in days"
                optional
                hint="One year is 365."
                error={errors.age_days?.message}
              >
                <Input inputMode="numeric" {...register("age_days")} />
              </FormField>
              <FormField
                label="Karma"
                optional
                hint="As your profile shows it."
                error={errors.karma?.message}
              >
                <Input {...register("karma")} />
              </FormField>
            </div>
            <p className="text-small text-muted">
              Some subreddits need a minimum age or karma. We use yours to warn you in time.
            </p>
          </>
        ) : (
          <p className="text-muted">
            {otherAccount && poster?.account
              ? "This is a different account, so the age and karma entered before will be cleared. "
              : ""}
            Only the person who posts can enter their account’s age and karma.
          </p>
        )}
        <FormProblem error={problem} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={isSubmitting} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={isSubmitting}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
