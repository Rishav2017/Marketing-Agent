"use client";

import { useLayoutEffect, useState, type ReactNode } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { emailField } from "@/lib/auth/fields";
import { emailLinks, type EmailLink } from "@/lib/auth/requests";
import { useAccountForm } from "@/lib/auth/use-account-form";
import { AuthCard } from "./auth-card";
import { CheckEmail } from "./check-email";
import { FormProblem } from "./form-problem";

const schema = z.object({ email: emailField });

interface EmailLinkFormProps {
  link: EmailLink;
  title: string;
  description: ReactNode;
  button: string;
  focusTitle?: boolean;
  footer?: ReactNode;
}

/** Asks for an address, then sends it a link. */
export function EmailLinkForm({ link, button, footer, ...card }: EmailLinkFormProps) {
  const { register, submit, problem, formState } = useAccountForm(schema);
  const [sentTo, setSentTo] = useState<string | null>(null);

  useLayoutEffect(() => () => setSentTo(null), []);

  if (sentTo) {
    return (
      <LinkSent
        link={link}
        email={sentTo}
        onChangeAddress={() => setSentTo(null)}
        footer={footer}
      />
    );
  }

  return (
    <AuthCard {...card} footer={footer}>
      <form
        noValidate
        method="post"
        className="flex flex-col gap-4"
        onSubmit={submit(async ({ email }) => {
          await emailLinks[link].request(email);
          setSentTo(email);
        })}
      >
        <FormProblem error={problem} />
        <FormField label="Email" error={formState.errors.email?.message}>
          <Input type="email" autoComplete="email" {...register("email")} />
        </FormField>
        <Button type="submit" size="lg" loading={formState.isSubmitting}>
          {button}
        </Button>
      </form>
    </AuthCard>
  );
}

interface LinkSentProps {
  link: EmailLink;
  email: string;
  onChangeAddress: () => void;
  footer?: ReactNode;
}

export function LinkSent({ link, email, onChangeAddress, footer }: LinkSentProps) {
  const { request, sent } = emailLinks[link];
  return (
    <CheckEmail
      description={sent(<strong className="font-medium text-ink">{email}</strong>)}
      resentMessage="If the address is right, another email is on its way."
      resend={() => request(email)}
      onChangeAddress={onChangeAddress}
      footer={footer}
    />
  );
}
