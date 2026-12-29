"use client";

import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Bell } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";

const unreadCount = z.object({ unread: z.number() });

/** The backend stops counting here. */
const MANY = 100;

/** Asks once a minute, and only while the tab is visible. Without an answer it is a plain link. */
export function NotificationBell() {
  const { id, apiPath, pagePath } = useOrganization();
  const pathname = usePathname();
  const { data } = useQuery({
    queryKey: ["organizations", id, "notifications", "unread-count"],
    queryFn: ({ signal }) => api.get(apiPath("/notifications/unread-count"), unreadCount, { signal }),
    refetchInterval: 60_000,
  });
  const unread = data?.unread ?? 0;
  const href = pagePath("/notifications");

  return (
    <Link
      href={href}
      aria-label={
        unread === 0
          ? "Notifications"
          : `Notifications, ${unread >= MANY ? `${MANY} or more` : unread} unread`
      }
      aria-current={pathname === href ? "page" : undefined}
      className={clsx(
        "focus-ring relative inline-flex size-control-sm shrink-0 items-center justify-center rounded-control text-muted transition-colors",
        "hover:bg-hover hover:text-ink active:bg-pressed aria-[current]:bg-accent-soft aria-[current]:text-accent-ink",
      )}
    >
      <Bell aria-hidden className="size-4" />
      {unread > 0 && (
        <span
          aria-hidden
          className="absolute -top-1 left-1/2 min-w-4 rounded-full bg-accent px-1 text-center text-caption font-semibold text-on-accent"
        >
          {unread >= MANY ? "99+" : unread}
        </span>
      )}
    </Link>
  );
}
