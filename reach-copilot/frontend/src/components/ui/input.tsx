"use client";

import { Input as BaseInput } from "@base-ui/react/input";
import clsx from "clsx";
import type { ComponentProps } from "react";
import { controlClass } from "./control-class";

type InputProps = Omit<ComponentProps<typeof BaseInput>, "className"> & { className?: string };

export function Input({ className, ...props }: InputProps) {
  return <BaseInput {...props} className={clsx(controlClass, "h-control", className)} />;
}
