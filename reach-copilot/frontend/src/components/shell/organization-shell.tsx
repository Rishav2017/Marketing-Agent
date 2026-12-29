"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import type { ReactNode } from "react";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { SignedInOnly } from "@/components/auth/signed-in-only";
import { PageFrame } from "@/components/page-frame";
import { buttonClass } from "@/components/ui/button-class";
import { useSession } from "@/lib/auth/session";
import { OrganizationFromAddress } from "@/lib/organization";
import { KeepFocus } from "./keep-focus";
import { NavDrawer } from "./nav-drawer";
import { NotificationBell } from "./notification-bell";
import { OrganizationSwitcher } from "./organization-switcher";
import { ProfileMenu } from "./profile-menu";
import { ShellFrame } from "./shell-frame";
import { Sidebar } from "./sidebar";

/** Everything around a page of an organization. Asks for sign-in first. */
export function OrganizationShell({ children }: { children: ReactNode }) {
  const { organizationId } = useParams<{ organizationId: string }>();
  const { data: user } = useSession();

  if (!user) {
    return (
      <ShellFrame>
        <SignedInOnly>{null}</SignedInOnly>
      </ShellFrame>
    );
  }
  if (!user.organizations.some(({ id }) => id === organizationId)) {
    return (
      <PageFrame actions={<SignOutButton />}>
        <OrganizationFromAddress>{null}</OrganizationFromAddress>
        {/* For example after someone else signed out here, and left their address behind. */}
        <div className="flex justify-center">
          <Link href="/" className={buttonClass({ variant: "secondary" })}>
            Go to your organizations
          </Link>
        </div>
      </PageFrame>
    );
  }
  return (
    <SignedInOnly>
      <OrganizationFromAddress>
        <ShellFrame
          sidebar={<Sidebar />}
          topBar={
            <>
              <NavDrawer />
              <OrganizationSwitcher />
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <NotificationBell />
                <ProfileMenu />
              </div>
            </>
          }
        >
          {children}
          {/* After the page, whose own effects run first. */}
          <KeepFocus />
        </ShellFrame>
      </OrganizationFromAddress>
    </SignedInOnly>
  );
}
