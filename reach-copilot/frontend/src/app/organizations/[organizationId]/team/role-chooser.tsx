"use client";

import { useId, type Ref } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { useOrganization } from "@/lib/organization";
import { ROLES, roleSchema, type Role } from "@/lib/roles";

interface RoleChooserProps {
  value: readonly Role[];
  onChange: (roles: Role[]) => void;
  error?: string;
  /** Goes to the first role, for moving focus to a mistake. */
  ref?: Ref<HTMLElement>;
}

export function RoleChooser({ value, onChange, error, ref }: RoleChooserProps) {
  const errorId = useId();
  const isOwner = useOrganization().roles.includes("owner");
  const roles = roleSchema.options.filter((role) => role !== "owner" || isOwner);

  return (
    <fieldset aria-describedby={error ? errorId : undefined} className="flex flex-col gap-3">
      <legend className="mb-2 font-medium">Roles</legend>
      {roles.map((role, index) => (
        <Checkbox
          key={role}
          ref={index === 0 ? ref : undefined}
          label={ROLES[role].label}
          hint={ROLES[role].description}
          checked={value.includes(role)}
          onCheckedChange={(checked) =>
            onChange(checked ? [...value, role] : value.filter((other) => other !== role))
          }
        />
      ))}
      {!isOwner && <p className="text-small text-muted">Only an owner can make someone an owner.</p>}
      {error && (
        <p id={errorId} role="alert" className="text-small text-danger-ink">
          {error}
        </p>
      )}
    </fieldset>
  );
}
