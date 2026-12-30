"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { SessionPending } from "@/components/auth/session-pending";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { PageFrame } from "@/components/page-frame";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button-class";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { linkClass } from "@/components/ui/link-class";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useSession, type CurrentUser } from "@/lib/auth/session";
import { isDemoSite } from "@/lib/demo-site";

/** Leads signed-in people to their organization, and tells others what this is. */
export function Home() {
  const session = useSession();
  const user = session.data;

  return (
    <PageFrame actions={user && <SignOutButton />}>
      {user?.organizations.length === 1 ? (
        <OpenOrganization {...user.organizations[0]} />
      ) : user ? (
        <YourOrganizations user={user} />
      ) : user === null ? (
        <Welcome />
      ) : (
        <SessionPending session={session} />
      )}
    </PageFrame>
  );
}

function Welcome() {
  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-title font-semibold">Reach Copilot</h1>
      <p className="text-lead text-muted">
        Finds conversations where people need what you make, and helps you write a useful reply. You
        review it, post it yourself, and say who you work for.
      </p>
      {isDemoSite() ? <OpenDemo /> : <SignUpOrIn />}
    </div>
  );
}

function SignUpOrIn() {
  return (
    <div className="mt-3 flex flex-wrap gap-3">
      <Link href="/sign-up" className={buttonClass({ size: "lg" })}>
        Create an account
      </Link>
      <Link href="/sign-in" className={buttonClass({ variant: "secondary", size: "lg" })}>
        Sign in
      </Link>
    </div>
  );
}

function OpenDemo() {
  return (
    <>
      <p className="text-muted">
        This is a demo. Its company, threads and numbers are made up, and prepared texts stand in
        for the AI. Everyone with the link shares it, so please enter nothing private.
      </p>
      <form action="/api/v1/demo" method="post" className="mt-3">
        <button type="submit" className={buttonClass({ size: "lg" })}>
          Open the demo
        </button>
      </form>
    </>
  );
}

function OpenOrganization({ id, name }: { id: string; name: string }) {
  const router = useRouter();

  useEffect(() => router.replace(`/organizations/${id}`), [router, id]);

  return (
    <Loading label={`Opening ${name}`}>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-3/5" />
        <Skeleton className="h-4 w-full" />
      </div>
    </Loading>
  );
}

function YourOrganizations({ user }: { user: CurrentUser }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="text-title font-semibold">Your organizations</h1>
        <p className="wrap-anywhere text-muted">Signed in as {user.email}</p>
      </div>
      {user.organizations.length === 0 ? (
        <Card>
          <EmptyState
            titleAs="h2"
            title="You are not in an organization"
            description="Ask an owner or admin of your organization to add you."
          />
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {user.organizations.map(({ id, name, roles }) => (
            <li
              key={id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-line bg-surface p-4"
            >
              <Link
                href={`/organizations/${id}`}
                className={`${linkClass} min-w-0 font-medium wrap-anywhere`}
              >
                {name}
              </Link>
              <span className="flex flex-wrap gap-1.5">
                {roles.map((role) => (
                  <Badge key={role}>
                    <span className="capitalize">{role}</span>
                  </Badge>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
