"use client";

import clsx from "clsx";
import { Eye, EyeOff } from "lucide-react";
import { useState, type ComponentProps } from "react";
import { IconButton } from "./icon-button";
import { Input } from "./input";

type PasswordInputProps = Omit<ComponentProps<typeof Input>, "type" | "autoComplete"> & {
  /** Tells password managers whether to fill in a password or suggest one. */
  autoComplete: "current-password" | "new-password";
};

export function PasswordInput({ className, disabled, ...props }: PasswordInputProps) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <Input
        autoCapitalize="none"
        spellCheck={false}
        {...props}
        disabled={disabled}
        type={shown ? "text" : "password"}
        // Edge would add its own button next to ours.
        className={clsx("pr-10 [&::-ms-reveal]:hidden", className)}
      />
      <IconButton
        label={shown ? "Hide password" : "Show password"}
        icon={shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        disabled={disabled}
        onClick={() => setShown(!shown)}
        className="absolute inset-y-0 right-0.5 my-auto"
      />
    </div>
  );
}
