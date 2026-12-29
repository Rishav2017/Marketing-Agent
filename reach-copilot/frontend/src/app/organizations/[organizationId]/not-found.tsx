"use client";

import Link from "next/link";
import { buttonClass } from "@/components/ui/button-class";
import { EmptyState } from "@/components/ui/empty-state";
import { useOrganization } from "@/lib/organization";

export default function NotFoundInOrganization() {
  const { pagePath } = useOrganization();
  return (
    <EmptyState
      titleAs="h1"
      title="Page not found"
      description="The link may be old, or the address may have a typo."
      action={
        <Link href={pagePath()} className={buttonClass({ variant: "secondary" })}>
          Go to the overview
        </Link>
      }
    />
  );
}
