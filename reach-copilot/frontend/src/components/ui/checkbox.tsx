"use client";

import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Field } from "@base-ui/react/field";
import { Check, Minus } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { FieldError, FieldHint } from "./form-field";

interface CheckboxProps {
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  name?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  /** Some, but not all, of the things it stands for are selected. */
  indeterminate?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  onBlur?: () => void;
  disabled?: boolean;
  required?: boolean;
  ref?: Ref<HTMLElement>;
}

export function Checkbox({
  label,
  hint,
  error,
  name,
  disabled,
  indeterminate,
  onCheckedChange,
  ...props
}: CheckboxProps) {
  return (
    <Field.Root
      name={name}
      disabled={disabled}
      invalid={Boolean(error)}
      className="grid grid-cols-[auto_1fr] gap-x-2"
    >
      <BaseCheckbox.Root
        {...props}
        indeterminate={indeterminate}
        onCheckedChange={(checked) => onCheckedChange?.(checked)}
        className="focus-ring mt-0.5 flex size-4.5 items-center justify-center rounded-small border border-control bg-surface text-on-accent transition-colors not-data-disabled:hover:border-ink not-data-disabled:active:bg-pressed data-checked:border-accent data-checked:bg-accent data-indeterminate:border-accent data-indeterminate:bg-accent data-invalid:border-danger data-disabled:cursor-not-allowed data-disabled:border-line data-disabled:bg-hover data-disabled:text-disabled"
      >
        <BaseCheckbox.Indicator className="flex">
          {indeterminate ? (
            <Minus aria-hidden className="size-3.5" strokeWidth={3} />
          ) : (
            <Check aria-hidden className="size-3.5" strokeWidth={3} />
          )}
        </BaseCheckbox.Indicator>
      </BaseCheckbox.Root>
      <Field.Label className="text-body text-ink select-none data-disabled:cursor-not-allowed data-disabled:text-disabled">
        {label}
      </Field.Label>
      <div className="col-start-2 flex flex-col">
        {hint && <FieldHint>{hint}</FieldHint>}
        <FieldError message={error} />
      </div>
    </Field.Root>
  );
}
