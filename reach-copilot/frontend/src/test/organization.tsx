import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { PathParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ReactNode } from "react";
import { ToastProvider } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createQueryClient } from "@/lib/api/query-client";
import { Announcer } from "@/lib/announce";
import { OrganizationFromAddress, type Permission } from "@/lib/organization";
import type { Role } from "@/lib/roles";

export const ORGANIZATION_ID = "11111111-1111-4111-8111-111111111111";

/** Renders a page as a member of "Acme" with these permissions. Stub `fetch` for its data. */
export function renderInOrganization(
  page: ReactNode,
  permissions: Permission[],
  roles: Role[] = ["owner"],
) {
  const client = createQueryClient();
  client.setQueryData(["session"], {
    id: "1",
    email: "ann@example.com",
    organizations: [{ id: ORGANIZATION_ID, name: "Acme", roles, permissions }],
  });
  client.setQueryDefaults(["session"], { enabled: false });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <PathParamsContext.Provider value={{ organizationId: ORGANIZATION_ID }}>
            <OrganizationFromAddress>{page}</OrganizationFromAddress>
          </PathParamsContext.Provider>
          <Announcer />
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
