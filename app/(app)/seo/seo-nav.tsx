"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

const SECTIONS = [
  { label: "Dashboard", pages: [{ label: "Dashboard", href: "/seo" }] },
  { label: "Growth Actions", pages: [{ label: "Growth Actions", href: "/seo/actions" }] },
  {
    label: "Site Performance",
    pages: [
      { label: "Site Audit", href: "/audits" },
      { label: "Position Tracking", href: "/seo/positions" },
    ],
  },
  {
    label: "Competitive Analysis",
    pages: [
      { label: "Domain Overview", href: "/seo/domain" },
      { label: "Organic Rankings", href: "/seo/rankings" },
      { label: "Top Pages", href: "/seo/top-pages" },
    ],
  },
  {
    label: "Off Page",
    pages: [
      { label: "Backlinks", href: "/seo/backlinks" },
      { label: "Backlink Audit", href: "/seo/backlink-audit" },
    ],
  },
];
const COMPETITIVE = ["/seo/domain", "/seo/rankings", "/seo/top-pages"];

/** The SEO area's own menu, at the top of its pages: the section, then the pages inside it. */
export function SeoNav() {
  const path = usePathname();
  const params = useSearchParams();
  const on = (href: string) => path === href || (href !== "/seo" && path.startsWith(`${href}/`));
  const section = SECTIONS.find((s) => s.pages.some((p) => on(p.href))) ?? SECTIONS[0];

  // Moving between the three competitive pages keeps the domain being looked at.
  const keep = COMPETITIVE.some(on) ? (["d", "report"] as const).filter((k) => params.get(k)).map((k) => `${k}=${encodeURIComponent(params.get(k)!)}`).join("&") : "";
  const to = (href: string) => (keep && COMPETITIVE.includes(href) ? `${href}?${keep}` : href);

  return (
    <div className="seo-nav">
      <nav className="seo-sections" aria-label="SEO sections">
        {SECTIONS.map((s) => (
          <Link key={s.label} href={to(s.pages[0].href)} className={s === section ? "active" : undefined} aria-current={s === section ? "true" : undefined}>
            {s.label}
          </Link>
        ))}
      </nav>
      {section.pages.length > 1 && (
        <nav className="tabs" aria-label={section.label}>
          {section.pages.map((p) => (
            <Link key={p.href} href={to(p.href)} className={`tab${on(p.href) ? " active" : ""}`} aria-current={on(p.href) ? "page" : undefined}>
              {p.label}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
