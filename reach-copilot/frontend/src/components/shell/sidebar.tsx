"use client";

import clsx from "clsx";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import Link from "next/link";
import { IconButton } from "@/components/ui/icon-button";
import { useOrganization } from "@/lib/organization";
import { NavLinks } from "./nav-links";
import { setSidebarCollapsed, useSidebarCollapsed } from "./sidebar-state";

/** The navigation on wide screens. NavDrawer takes its place on small ones. */
export function Sidebar() {
  const collapsed = useSidebarCollapsed();
  const { pagePath } = useOrganization();

  return (
    <nav aria-label="Main" className="flex min-h-full flex-col gap-3 p-3">
      <div
        className={clsx("flex h-control items-center", collapsed ? "justify-center" : "justify-between")}
      >
        {!collapsed && (
          <Link
            href={pagePath()}
            className="focus-ring rounded-small px-2.5 text-heading font-semibold whitespace-nowrap"
          >
            Reach Copilot
          </Link>
        )}
        <IconButton
          label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          icon={collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
          onClick={() => setSidebarCollapsed(!collapsed)}
        />
      </div>
      <NavLinks collapsed={collapsed} />
    </nav>
  );
}
