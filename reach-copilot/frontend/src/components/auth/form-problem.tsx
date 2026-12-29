import type { ReactNode } from "react";
import { Notice } from "@/components/ui/notice";
import type { ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";

/** Why a form was not accepted, with an optional way out. */
export function FormProblem({ error, children }: { error: ApiError | null; children?: ReactNode }) {
  if (!error) return null;
  const unexpected = error.status !== null && error.status >= 500;
  return (
    <Notice tone="danger">
      <p>{describeError(error)}</p>
      {unexpected && error.requestId && (
        <p className="text-small wrap-anywhere select-all">Reference: {error.requestId}</p>
      )}
      {children}
    </Notice>
  );
}
