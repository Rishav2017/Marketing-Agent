"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useLayoutEffect, useState } from "react";
import { z } from "zod";
import { AuthCard } from "@/components/auth/auth-card";
import { LinkSent } from "@/components/auth/email-link-form";
import { FormProblem } from "@/components/auth/form-problem";
import { nextPath, SendOnSignedIn } from "@/components/auth/send-on-signed-in";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { linkClass } from "@/components/ui/link-class";
import { Notice } from "@/components/ui/notice";
import { PasswordInput } from "@/components/ui/password-input";
import { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { currentPasswordField, emailField } from "@/lib/auth/fields";
import { emailLinks, signIn } from "@/lib/auth/requests";
import { continueAt } from "@/lib/auth/session";
import { useAccountForm } from "@/lib/auth/use-account-form";

const schema = z.object({ email: emailField, password: currentPasswordField });

export function SignInForm() {
  const { register, submit, problem, formState } = useAccountForm(schema);
  const [triedEmail, setTriedEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);

  useLayoutEffect(() => () => setSentTo(null), []);

  if (sentTo) {
    return <LinkSent link="confirm" email={sentTo} onChangeAddress={() => setSentTo(null)} />;
  }

  return (
    <AuthCard
      title="Sign in"
      footer={
        <>
          <p>
            <Link href="/reset-password" className={linkClass}>
              Forgot your password?
            </Link>
          </p>
          <p>
            New to Reach Copilot?{" "}
            <Link href="/sign-up" className={linkClass}>
              Create an account
            </Link>
          </p>
        </>
      }
    >
      <SendOnSignedIn />
      {!problem && (
        <Suspense>
          <PasswordChanged />
        </Suspense>
      )}
      <form
        noValidate
        method="post"
        className="flex flex-col gap-4"
        onSubmit={submit(async (values) => {
          setTriedEmail(values.email);
          await signIn(values);
          await continueAt(nextPath());
        })}
      >
        <FormProblem error={problem}>
          {problem?.code === "sign_in_failed" && (
            <NewConfirmationLink email={triedEmail} onSent={() => setSentTo(triedEmail)} />
          )}
        </FormProblem>
        <FormField label="Email" error={formState.errors.email?.message}>
          <Input type="email" autoComplete="username" {...register("email")} />
        </FormField>
        <FormField label="Password" error={formState.errors.password?.message}>
          <PasswordInput autoComplete="current-password" {...register("password")} />
        </FormField>
        <Button type="submit" size="lg" loading={formState.isSubmitting}>
          Sign in
        </Button>
      </form>
    </AuthCard>
  );
}

function PasswordChanged() {
  if (useSearchParams().get("changed") !== "password") return null;
  return <Notice tone="success">Your password was changed. Sign in with the new one.</Notice>;
}

function NewConfirmationLink({ email, onSent }: { email: string; onSent: () => void }) {
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function send() {
    if (sending) return;
    setSending(true);
    setProblem(null);
    try {
      await emailLinks.confirm.request(email);
      onSent();
    } catch (error) {
      setSending(false);
      if (!(error instanceof ApiError)) throw error;
      setProblem(describeError(error));
    }
  }

  return (
    <>
      <p>
        Never opened our confirmation email?{" "}
        <button
          type="button"
          aria-busy={sending || undefined}
          onClick={send}
          className="focus-ring cursor-pointer rounded-small font-medium underline underline-offset-3"
        >
          Send a new link
        </button>
      </p>
      {problem && <p>{problem}</p>}
    </>
  );
}
