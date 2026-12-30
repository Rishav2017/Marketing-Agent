import Link from "next/link";

/** The two kinds of ad plan live under one "Ads" entry in the sidebar. */
export function AdsTabs({ active }: { active: "search" | "meta" }) {
  return (
    <nav className="tabs ads-tabs" aria-label="Kind of ad">
      <Link className={`tab${active === "search" ? " active" : ""}`} href="/ads" aria-current={active === "search" ? "page" : undefined}>
        Google Search
      </Link>
      <Link className={`tab${active === "meta" ? " active" : ""}`} href="/ads/meta" aria-current={active === "meta" ? "page" : undefined}>
        Facebook and Instagram
      </Link>
    </nav>
  );
}
