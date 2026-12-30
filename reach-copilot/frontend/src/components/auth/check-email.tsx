"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { ApiError } from "@/lib/api/client";
import { AuthCard } from "./auth-card";
import { FormProblem } from "./form-problem";

interface CheckEmailProps {
  /** Must not say whether the address has an account. */
  description: ReactNode;
  resentMessage: string;
  resend: () => Promise<void>;
  onChangeAddress: () => void;
  footer?: ReactNode;
}

export function CheckEmail({
  description,
  resentMessage,
  resend,
  onChangeAddress,
  footer,
}: CheckEmailProps) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [problem, setProblem] = useState<ApiError | null>(null);

  async function sendAgain() {
    setState("sending");
    setProblem(null);
    try {
      await resend();
      setState("sent");
    } catch (error) {
      setState("idle");
      if (!(error instanceof ApiError)) throw error;
      setProblem(error);
    }
  }

  return (
    <AuthCard focusTitle title="Check your email" description={description} footer={footer}>
      <p className="text-muted">
        The link works for one hour. If nothing arrives in a few minutes, look in your spam folder.
      </p>
      <FormProblem error={problem} />
      {state === "sent" && <Notice tone="success">{resentMessage}</Notice>}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button variant="secondary" loading={state === "sending"} onClick={sendAgain}>
          Send it again
        </Button>
        <Button variant="secondary" onClick={onChangeAddress}>
          Use a different address
        </Button>
      </div>
    </AuthCard>
  );
}
