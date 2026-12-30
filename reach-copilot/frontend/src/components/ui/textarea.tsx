"use client";

import { Field } from "@base-ui/react/field";
import clsx from "clsx";
import type { ComponentProps } from "react";
import { controlClass } from "./control-class";

type TextareaProps = Omit<ComponentProps<"textarea">, "defaultValue" | "value"> & {
  value?: string;
  defaultValue?: string;
};

export function Textarea({
  className,
  rows = 4,
  ref,
  value,
  defaultValue,
  disabled,
  ...props
}: TextareaProps) {
  return (
    <Field.Control
      value={value}
      defaultValue={defaultValue}
      disabled={disabled}
      render={<textarea {...props} ref={ref} rows={rows} />}
      className={clsx(controlClass, "block resize-y py-2", className)}
    />
  );
}
