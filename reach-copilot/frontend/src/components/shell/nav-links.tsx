"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Tooltip } from "@/components/ui/tooltip";
import { useOrganization } from "@/lib/organization";
import { currentMark, navigation } from "./navigation";

interface NavLinksProps {
  /** Shows icons only. The names stay for screen readers and in tooltips. */
  collapsed?: boolean;
  onFollow?: () => void;
}

export function NavLinks({ collapsed = false, onFollow }: NavLinksProps) {
  const pathname = usePathname();
  const { can, pagePath } = useOrganization();

  return (
    <ul className="flex flex-col gap-0.5">
      {navigation
        .filter(({ needs }) => !needs || can(needs))
        .map(({ label, path, icon: Icon }) => {
          const href = pagePath(path);
          const link = (
            <Link
              href={href}
              aria-current={currentMark(pathname, href, path)}
              onClick={onFollow}
              className={clsx(
                "focus-ring flex h-control items-center gap-3 rounded-control px-2.5 font-medium text-muted transition-colors",
                "hover:bg-hover hover:text-ink active:bg-pressed",
                "aria-[current]:bg-accent-soft aria-[current]:text-accent-ink",
              )}
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className={collapsed ? "sr-only" : "truncate"}>{label}</span>
            </Link>
          );
          return (
            <li key={path}>
              {collapsed ? (
                <Tooltip content={label} side="right">
                  {link}
                </Tooltip>
              ) : (
                link
              )}
            </li>
          );
        })}
    </ul>
  );
}
