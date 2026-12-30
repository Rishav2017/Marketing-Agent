import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button-class";
import { EmptyState } from "@/components/ui/empty-state";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-prose flex-col justify-center px-6">
      <EmptyState
        titleAs="h1"
        title="Page not found"
        description="The link may be old, or the address may have a typo."
        action={
          <Link href="/" className={buttonClass({ variant: "secondary" })}>
            Go to the start page
          </Link>
        }
      />
    </main>
  );
}
