import { Suspense } from "react";
import { OrganizationShell } from "@/components/shell/organization-shell";
import { ShellFrame } from "@/components/shell/shell-frame";

export default function OrganizationLayout({
  children,
}: LayoutProps<"/organizations/[organizationId]">) {
  return (
    <Suspense fallback={<ShellFrame />}>
      <OrganizationShell>{children}</OrganizationShell>
    </Suspense>
  );
}
