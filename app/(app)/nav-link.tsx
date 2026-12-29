"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export function NavLink({ href, match, sub, children }: { href: string; match?: string[]; sub?: boolean; children: ReactNode }) {
  const path = usePathname();
  const active = href === "/" ? path === "/" : [href, ...(match ?? [])].some((p) => path === p || path.startsWith(`${p}/`));
  return (
    <Link href={href} className={`nav-item${sub ? " sub" : ""}${active ? " active" : ""}`} aria-current={active ? "page" : undefined}>
      {children}
    </Link>
  );
}
