"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { useOrganization, type Permission } from "@/lib/organization";

const sections: { path: `/settings${string}`; label: string; needs: Permission[] }[] = [
  { path: "/settings", label: "General", needs: ["view_organization"] },
  { path: "/settings/profile", label: "Product profile", needs: ["view_work"] },
  { path: "/settings/lists", label: "Search lists", needs: ["view_work"] },
  { path: "/settings/searches", label: "Searches", needs: ["view_work"] },
  {
    path: "/settings/identities",
    label: "Posting identities",
    needs: ["manage_team", "publish_replies"],
  },
  { path: "/settings/usage", label: "Usage", needs: ["manage_limits"] },
  { path: "/settings/activity", label: "Activity", needs: ["manage_settings"] },
  { path: "/settings/data", label: "Data", needs: ["export_organization", "delete_organization"] },
];

/** The heading and the sections a person may open. Any one of `needs` is enough. */
export function SettingsFrame({ children }: { children: ReactNode }) {
  const { name, can, pagePath } = useOrganization();
  const current = usePathname();

  return (
    <>
      <PageHeader title="Settings" description={name} />
      <nav aria-label="Settings" className="mb-6 overflow-x-auto border-b border-line">
        <ul className="flex gap-5">
          {sections
            .filter(({ needs }) => needs.some(can))
            .map(({ path, label }) => {
              const isCurrent = current === pagePath(path);
              return (
                <li key={path} className="shrink-0">
                  <Link
                    href={pagePath(path)}
                    aria-current={isCurrent ? "page" : undefined}
                    className={clsx(
                      "flex h-control-lg items-center rounded-small border-b-2 px-0.5 font-medium whitespace-nowrap transition-colors hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus active:text-accent-ink",
                      isCurrent
                        ? "rounded-b-none border-accent text-ink"
                        : "border-transparent text-muted",
                    )}
                  >
                    {label}
                  </Link>
                </li>
              );
            })}
        </ul>
      </nav>
      {children}
    </>
  );
}
