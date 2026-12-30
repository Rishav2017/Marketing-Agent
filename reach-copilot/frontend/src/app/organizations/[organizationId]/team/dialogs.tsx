"use client";

import { useState, type ReactNode } from "react";
import { Controller } from "react-hook-form";
import { z } from "zod";
import { FormProblem } from "@/components/auth/form-problem";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { emailField } from "@/lib/auth/fields";
import { useOrganization } from "@/lib/organization";
import { roleSchema } from "@/lib/roles";
import { useApiForm } from "@/lib/use-api-form";
import { invitationSchema, memberSchema, useRefreshTeam, type Member } from "./requests";
import { RoleChooser } from "./role-chooser";

const rolesField = z.array(roleSchema).min(1, "Choose at least one role.");
const inviteSchema = z.object({ email: emailField, roles: rolesField });
const rolesSchema = z.object({ roles: rolesField });

const cancel = (
  <DialogClose>
    <Button variant="secondary">Cancel</Button>
  </DialogClose>
);

export function InviteDialog({ onClose }: { onClose: () => void }) {
  const { apiPath, name } = useOrganization();
  const refresh = useRefreshTeam();
  const toast = useToast();
  const { register, control, submit, problem, formState } = useApiForm(inviteSchema, {
    defaultValues: { email: "", roles: [] },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Invite someone"
      description={`They get an email with a link to join ${name}. It works for 7 days.`}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={submit(async (values) => {
          try {
            await api.post(apiPath("/invitations"), invitationSchema, values);
          } finally {
            refresh();
          }
          toast({ tone: "success", title: "Invitation sent", description: values.email });
          onClose();
        })}
      >
        <FormProblem error={problem} />
        <FormField label="Email" error={formState.errors.email?.message}>
          <Input type="email" autoComplete="off" {...register("email")} />
        </FormField>
        <Controller
          control={control}
          name="roles"
          render={({ field, fieldState }) => (
            <RoleChooser
              ref={field.ref}
              value={field.value}
              onChange={field.onChange}
              error={fieldState.error?.message}
            />
          )}
        />
        <div className="flex flex-wrap justify-end gap-2">
          {cancel}
          <Button type="submit" loading={formState.isSubmitting}>
            Send invitation
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function RolesDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const { apiPath } = useOrganization();
  const refresh = useRefreshTeam();
  const toast = useToast();
  const { control, submit, problem, formState } = useApiForm(rolesSchema, {
    defaultValues: { roles: member.roles },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Change roles"
      description={<span className="wrap-anywhere">{member.name}</span>}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={submit(async (values) => {
          try {
            await api.patch(apiPath(`/members/${member.id}`), memberSchema, values);
          } finally {
            refresh();
          }
          toast({ tone: "success", title: "Roles changed", description: member.name });
          onClose();
        })}
      >
        <FormProblem error={problem} />
        <Controller
          control={control}
          name="roles"
          render={({ field, fieldState }) => (
            <RoleChooser
              ref={field.ref}
              value={field.value}
              onChange={field.onChange}
              error={fieldState.error?.message}
            />
          )}
        />
        <div className="flex flex-wrap justify-end gap-2">
          {cancel}
          <Button type="submit" loading={formState.isSubmitting}>
            Save roles
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

interface ConfirmDialogProps {
  title: string;
  description: ReactNode;
  button: string;
  /** Throws an ApiError when refused. The dialog then stays open and says why. */
  action: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmDialog({ title, description, button, action, onClose }: ConfirmDialogProps) {
  const refresh = useRefreshTeam();
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);

  async function confirm() {
    setWorking(true);
    setProblem(null);
    try {
      await action();
      refresh();
      onClose();
    } catch (error) {
      setWorking(false);
      if (!(error instanceof ApiError)) throw error;
      refresh();
      setProblem(error);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={title}
      description={<span className="wrap-anywhere">{description}</span>}
      actions={
        <>
          {cancel}
          <Button variant="danger" loading={working} onClick={confirm}>
            {button}
          </Button>
        </>
      }
    >
      <FormProblem error={problem} />
    </Dialog>
  );
}
