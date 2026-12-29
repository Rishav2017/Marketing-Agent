"use client";

import { Field } from "@base-ui/react/field";
import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";

export function FieldHint({ children }: { children: ReactNode }) {
  return <Field.Description className="text-small text-muted">{children}</Field.Description>;
}

/** An alert, because some forms leave the focus on their button. */
export function FieldError({ message }: { message?: string }) {
  return (
    <Field.Error
      match={Boolean(message)}
      role="alert"
      className="flex gap-1 text-small text-danger-ink"
    >
      <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      {message}
    </Field.Error>
  );
}

interface FormFieldProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  optional?: boolean;
  disabled?: boolean;
  /** One Input, Textarea or Select. It is tied to the label, hint and error. */
  children: ReactNode;
}

export function FormField({ label, hint, error, optional, disabled, children }: FormFieldProps) {
  return (
    <Field.Root disabled={disabled} invalid={Boolean(error)} className="flex flex-col gap-1.5">
      <Field.Label className="text-body font-medium text-ink data-disabled:text-disabled">
        {label}
        {optional && <span className="font-regular text-muted"> (optional)</span>}
      </Field.Label>
      {children}
      {hint && <FieldHint>{hint}</FieldHint>}
      <FieldError message={error} />
    </Field.Root>
  );
}
