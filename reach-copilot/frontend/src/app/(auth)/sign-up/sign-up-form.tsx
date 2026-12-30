"use client";

import Link from "next/link";
import { useLayoutEffect, useState } from "react";
import { z } from "zod";
import { AuthCard } from "@/components/auth/auth-card";
import { CheckEmail } from "@/components/auth/check-email";
import { FormProblem } from "@/components/auth/form-problem";
import { SendOnSignedIn } from "@/components/auth/send-on-signed-in";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { linkClass } from "@/components/ui/link-class";
import { PasswordInput } from "@/components/ui/password-input";
import { emailField, NEW_PASSWORD_HINT, newPasswordField } from "@/lib/auth/fields";
import { forgetInvitation, useHasInvitation } from "@/lib/auth/invitation";
import { emailLinks, signUp } from "@/lib/auth/requests";
import { useAccountForm } from "@/lib/auth/use-account-form";

const account = { email: emailField, password: newPasswordField };
const withOrganization = z.object({
  organization_name: z.string().trim().min(1, "Enter the name of your organization."),
  ...account,
});
// The backend then creates no organization.
const forInvitation = z.object(account);

const signInLink = (
  <p>
    Already have an account?{" "}
    <Link href="/sign-in" className={linkClass}>
      Sign in
    </Link>
  </p>
);

interface SignUpValues {
  organization_name?: string;
  email: string;
  password: string;
}

export function SignUpForm() {
  const invited = useHasInvitation();
  const { register, submit, reset, problem, formState } = useAccountForm<SignUpValues>(
    invited ? forInvitation : withOrganization,
  );
  const [sentTo, setSentTo] = useState<string | null>(null);

  useLayoutEffect(() => () => setSentTo(null), []);

  if (sentTo) {
    return (
      <>
        {/* The link may be opened in another tab. */}
        <SendOnSignedIn />
        <CheckEmail
          description={
            <p>
              We are sending a link to <strong className="font-medium text-ink">{sentTo}</strong>.
              Open it to continue.
            </p>
          }
          resentMessage="If the address still needs to be confirmed, a new link is on its way."
          resend={() => emailLinks.confirm.request(sentTo)}
          onChangeAddress={() => setSentTo(null)}
          footer={signInLink}
        />
      </>
    );
  }

  return (
    <AuthCard
      title="Create an account"
      description={
        invited
          ? "Use the email address your invitation was sent to."
          : "Find conversations your product can help with, and reply as yourself."
      }
      footer={signInLink}
    >
      <SendOnSignedIn />
      <form
        noValidate
        method="post"
        className="flex flex-col gap-4"
        onSubmit={submit(async (values) => {
          await signUp(values);
          reset(); // Do not keep the password.
          setSentTo(values.email);
        })}
      >
        <FormProblem error={problem} />
        {!invited && (
          <FormField
            label="Organization"
            hint="The company or team you will reply for."
            error={formState.errors.organization_name?.message}
          >
            <Input
              autoComplete="organization"
              maxLength={200}
              {...register("organization_name", { shouldUnregister: true })}
            />
          </FormField>
        )}
        <FormField label="Work email" error={formState.errors.email?.message}>
          <Input type="email" autoComplete="username" {...register("email")} />
        </FormField>
        <FormField
          label="Password"
          hint={NEW_PASSWORD_HINT}
          error={formState.errors.password?.message}
        >
          <PasswordInput autoComplete="new-password" {...register("password")} />
        </FormField>
        <Button type="submit" size="lg" loading={formState.isSubmitting}>
          Create account
        </Button>
        {invited && (
          <Button variant="ghost" onClick={forgetInvitation}>
            Start my own organization instead
          </Button>
        )}
      </form>
    </AuthCard>
  );
}
