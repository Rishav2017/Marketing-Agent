"use client";

import Link from "next/link";
import { useState } from "react";
import { z } from "zod";
import { AuthCard } from "@/components/auth/auth-card";
import { EmailLinkForm } from "@/components/auth/email-link-form";
import { FormProblem } from "@/components/auth/form-problem";
import { LinkPending } from "@/components/auth/link-pending";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { linkClass } from "@/components/ui/link-class";
import { PasswordInput } from "@/components/ui/password-input";
import { NEW_PASSWORD_HINT, newPasswordField } from "@/lib/auth/fields";
import { resetPassword } from "@/lib/auth/requests";
import { continueAt } from "@/lib/auth/session";
import { useAccountForm } from "@/lib/auth/use-account-form";
import { useLinkToken } from "@/lib/auth/use-link-token";

const schema = z.object({ password: newPasswordField });

export function ResetPassword() {
  const [token, forgetToken] = useLinkToken();
  const [askedForNew, setAskedForNew] = useState(false);

  if (token === undefined) return <LinkPending title="Reset your password" />;
  if (token) {
    return (
      <NewPasswordForm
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
      link="reset"
      title="Reset your password"
      focusTitle={askedForNew}
      description="Enter your email address and we will send you a link to choose a new password."
      button="Send the link"
      footer={signInLink}
    />
  );
}

const signInLink = (
  <p>
    Remembered it?{" "}
    <Link href="/sign-in" className={linkClass}>
      Sign in
    </Link>
  </p>
);

function NewPasswordForm({ token, onNewLink }: { token: string; onNewLink: () => void }) {
  const { register, submit, problem, formState } = useAccountForm(schema);

  return (
    <AuthCard
      title="Choose a new password"
      description="This signs you out everywhere, so nobody else stays signed in."
      footer={signInLink}
    >
      <form
        noValidate
        method="post"
        className="flex flex-col gap-4"
        onSubmit={submit(async ({ password }) => {
          await resetPassword({ token, password });
          // The reset ended every session, also one in this browser.
          await continueAt("/sign-in?changed=password");
        })}
      >
        <FormProblem error={problem} />
        <FormField
          label="New password"
          hint={NEW_PASSWORD_HINT}
          error={formState.errors.password?.message}
        >
          <PasswordInput autoComplete="new-password" {...register("password")} />
        </FormField>
        <Button type="submit" size="lg" loading={formState.isSubmitting}>
          Change password
        </Button>
        {problem?.code === "invalid_link" && (
          <Button variant="secondary" size="lg" onClick={onNewLink}>
            Get a new link
          </Button>
        )}
      </form>
    </AuthCard>
  );
}
