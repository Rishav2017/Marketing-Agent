"use client";

import { useParams } from "next/navigation";
import { createContext, useContext, type ReactNode } from "react";
import { ErrorState } from "@/components/ui/error-state";
import { useSession, type CurrentUser } from "@/lib/auth/session";

/** The names in src/reach_copilot/organizations/permissions.py. */
export type Permission =
  | "view_organization"
  | "view_work"
  | "view_analytics"
  | "export_analytics"
  | "manage_discovery"
  | "manage_knowledge"
  | "propose_policies"
  | "approve_policies"
  | "edit_drafts"
  | "approve_drafts"
  | "publish_replies"
  | "manage_settings"
  | "manage_team"
  | "manage_integrations"
  | "manage_limits"
  | "manage_billing"
  | "export_organization"
  | "delete_organization";

type Membership = CurrentUser["organizations"][number];

const Current = createContext<Membership | null>(null);

/**
 * The organization in the address. Start query keys with its id, so organizations never mix:
 * `queryKey: ["organizations", id, "keywords"]`.
 */
export function useOrganization() {
  const organization = useContext(Current);
  if (!organization) throw new Error("useOrganization needs OrganizationFromAddress around it");
  const { id, name, roles, permissions } = organization;
  return {
    id,
    name,
    roles,
    /** For hiding what someone may not use. The backend checks every request itself. */
    can: (permission: Permission) => permissions.includes(permission),
    /** `api.get(apiPath("/keywords"), ...)` */
    apiPath: (path: string) => `/organizations/${id}${path}` as const,
    /** `<Link href={pagePath("/team")}>` */
    pagePath: (path = "") => `/organizations/${id}${path}`,
  };
}

/** Use inside SignedInOnly. The key drops all state when another organization is opened. */
export function OrganizationFromAddress({ children }: { children: ReactNode }) {
  const { organizationId } = useParams<{ organizationId: string }>();
  const { data: user } = useSession();
  const organization = user?.organizations.find(({ id }) => id === organizationId);
  if (!organization) {
    return (
      <ErrorState
        titleAs="h1"
        title="This organization was not found"
        description="It may have been deleted, or you are not a member of it."
      />
    );
  }
  return (
    <Current.Provider key={organization.id} value={organization}>
      {children}
    </Current.Provider>
  );
}
