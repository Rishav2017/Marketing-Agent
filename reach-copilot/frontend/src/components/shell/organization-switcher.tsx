"use client";

import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, MenuLink } from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/auth/session";
import { useOrganization } from "@/lib/organization";

/** Always shows the current organization. It is a menu for people who are in several. */
export function OrganizationSwitcher() {
  const { id: currentId, name } = useOrganization();
  const organizations = useSession().data?.organizations ?? [];

  if (organizations.length < 2) {
    return (
      <p title={name} className="min-w-0 truncate px-2 font-medium">
        {name}
      </p>
    );
  }
  return (
    <DropdownMenu
      trigger={
        <Button
          variant="ghost"
          size="sm"
          aria-label={`${name}, switch organization`}
          className="min-w-0 shrink! px-2! text-body!"
        >
          <span className="truncate">{name}</span>
          <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted" />
        </Button>
      }
    >
      {organizations.map((organization) => {
        const current = organization.id === currentId;
        return (
          <MenuLink
            key={organization.id}
            href={`/organizations/${organization.id}`}
            current={current}
          >
            <span className="min-w-0 flex-1 wrap-anywhere">{organization.name}</span>
            {current && <Check aria-hidden />}
          </MenuLink>
        );
      })}
    </DropdownMenu>
  );
}
