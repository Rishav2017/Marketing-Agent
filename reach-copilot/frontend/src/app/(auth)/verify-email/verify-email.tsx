"use client";

import Link from "next/link";
import { useState } from "react";
import { z } from "zod";
import { AuthCard } from "@/components/auth/auth-card";
import { EmailLinkForm } from "@/components/auth/email-link-form";
import { FormProblem } from "@/components/auth/form-problem";
import { LinkPending } from "@/components/auth/link-pending";
import { nextPath } from "@/components/auth/send-on-signed-in";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { linkClass } from "@/components/ui/link-class";
import { PasswordInput } from "@/components/ui/password-input";
import { currentPasswordField } from "@/lib/auth/fields";
import { confirmEmail } from "@/lib/auth/requests";
import { continueAt } from "@/lib/auth/session";
import { useAccountForm } from "@/lib/auth/use-account-form";
import { useLinkToken } from "@/lib/auth/use-link-token";

const TITLE = "Confirm your email";

const schema = z.object({ password: currentPasswordField });

export function VerifyEmail() {
  const [token, forgetToken] = useLinkToken();
  const [askedForNew, setAskedForNew] = useState(false);

  if (token === undefined) return <LinkPending title={TITLE} />;
  if (token) {
    return (
      <ConfirmForm
        token={token}
        onNewLink={() => {
          forgetToken();
          setAskedForNew(true);
        }}
      />
    );
  }
  return (
    <EmailLinkForm
      link="confirm"
      title={TITLE}
      focusTitle={askedForNew}
      description="Open the link in the email we sent you. If it is lost or too old, ask for a new one."
      button="Send a new link"
      footer={signInLink}
    />
  );
}

const signInLink = (
  <p>
    Already confirmed?{" "}
    <Link href="/sign-in" className={linkClass}>
      Sign in
    </Link>
  </p>
);

function ConfirmForm({ token, onNewLink }: { token: string; onNewLink: () => void }) {
  const { register, submit, problem, formState } = useAccountForm(schema);

  return (
    <AuthCard
      title={TITLE}
      description="Enter the password you chose when you signed up. It shows that this account is yours."
      footer={
        <>
          {signInLink}
          <p>
            <Link href="/reset-password" className={linkClass}>
              Forgot your password?
            </Link>
          </p>
        </>
      }
    >
      <form
        noValidate
        method="post"
        className="flex flex-col gap-4"
        onSubmit={submit(async ({ password }) => {
          await confirmEmail({ token, password });
          await continueAt(nextPath());
        })}
      >
        <FormProblem error={problem} />
        <FormField label="Password" error={formState.errors.password?.message}>
          <PasswordInput autoComplete="current-password" {...register("password")} />
        </FormField>
        <Button type="submit" size="lg" loading={formState.isSubmitting}>
          Confirm and sign in
        </Button>
        {problem?.code === "invalid_link_or_password" && (
          <Button variant="secondary" size="lg" onClick={onNewLink}>
            Get a new link
          </Button>
        )}
      </form>
    </AuthCard>
  );
}
