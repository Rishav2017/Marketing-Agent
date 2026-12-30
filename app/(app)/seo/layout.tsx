import { Suspense } from "react";
import { SeoNav } from "@/app/(app)/seo/seo-nav";

/** Every SEO page starts with the SEO area's own menu. */
export default function SeoLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <Suspense>
        <SeoNav />
      </Suspense>
      {children}
    </>
  );
}
