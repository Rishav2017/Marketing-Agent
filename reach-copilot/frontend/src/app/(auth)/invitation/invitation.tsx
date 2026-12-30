"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { AuthCard } from "@/components/auth/auth-card";
import { FormProblem } from "@/components/auth/form-problem";
import { LinkPending } from "@/components/auth/link-pending";
import { SessionPending } from "@/components/auth/session-pending";
import { LoadProblem } from "@/components/load-problem";
import { Button } from "@/components/ui/button";
import { buttonClass } from "@/components/ui/button-class";
import { ApiError } from "@/lib/api/client";
import { acceptInvitation, previewInvitation, useInvitationToken } from "@/lib/auth/invitation";
import { continueAt, signOut, useSession } from "@/lib/auth/session";
import { ROLES } from "@/lib/roles";

const TITLE = "Your invitation";

export function InvitationPage() {
  const [token, forget] = useInvitationToken();
  const session = useSession();
  const user = session.data;

  if (token === undefined) return <LinkPending title={TITLE} />;
  if (token === null) return <NoInvitation />;
  if (user === undefined) return <SessionPending session={session} />;
  if (user === null) return <SignInFirst />;
  return <OpenInvitation key={user.id} token={token} email={user.email} onForget={forget} />;
}

function NoInvitation() {
  return (
    <AuthCard
      title={TITLE}
      description="Open the link in your invitation email to see it here. If you closed this page before joining, open the link again."
    >
      <Link href="/" className={buttonClass({ variant: "secondary", size: "lg" })}>
        Go to the start page
      </Link>
    </AuthCard>
  );
}

function SignInFirst() {
  return (
    <AuthCard
      title="You are invited to Reach Copilot"
      description="Use the email address the invitation was sent to. You will come back here afterwards."
    >
      <div className="flex flex-col gap-3">
        <Link href="/sign-up" className={buttonClass({ size: "lg" })}>
          Create an account
        </Link>
        <Link href="/sign-in" className={buttonClass({ variant: "secondary", size: "lg" })}>
          Sign in
        </Link>
      </div>
    </AuthCard>
  );
}

function isUnusable(error: unknown) {
  return error instanceof ApiError && error.code === "invitation_not_found";
}

interface OpenInvitationProps {
  token: string;
  email: string;
  onForget: () => void;
}

function OpenInvitation({ token, email, onForget }: OpenInvitationProps) {
  // Another link always loads the page afresh, so the token can stay out of the key.
  const preview = useQuery({
    queryKey: ["invitation"],
    queryFn: ({ signal }) => previewInvitation(token, signal),
    staleTime: 0,
  });
  const [joining, setJoining] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);

  async function join() {
    setJoining(true);
    setProblem(null);
    try {
      const { id } = await acceptInvitation(token);
      onForget();
      // Afresh, so that this and other tabs learn about the new organization.
      await continueAt(`/organizations/${id}`);
    } catch (error) {
      setJoining(false);
      if (!(error instanceof ApiError)) throw error;
      if (isUnusable(error)) void preview.refetch();
      setProblem(error);
    }
  }

  if (isUnusable(preview.error)) return <Unusable email={email} onForget={onForget} />;
  if (!preview.data) {
    if (!preview.error) return <LinkPending title={TITLE} />;
    return (
      <LoadProblem titleAs="h1" title="Your invitation could not be loaded" query={preview} />
    );
  }

  const { organization_name: name, roles, already_member: isMember } = preview.data;
  return (
    <AuthCard
      title={isMember ? `You are already a member of ${name}` : `Join ${name}`}
      description={`Signed in as ${email}`}
    >
      <div className="flex flex-col gap-2">
        <p>{isMember ? "Your roles:" : "You will have these roles:"}</p>
        <ul className="flex flex-col gap-2">
          {roles.map((role) => (
            <li key={role}>
              <span className="font-medium">{ROLES[role].label}.</span>{" "}
              <span className="text-muted">{ROLES[role].description}</span>
            </li>
          ))}
        </ul>
      </div>
      <FormProblem error={problem} />
      <div className="flex flex-col gap-3">
        <Button size="lg" loading={joining} onClick={join}>
          {isMember ? "Open the organization" : "Join the organization"}
        </Button>
        {!isMember && (
          <Link
            href="/"
            onClick={onForget}
            className={buttonClass({ variant: "secondary", size: "lg" })}
          >
            Not now
          </Link>
        )}
      </div>
    </AuthCard>
  );
}

/** The backend does not say which reason it was, so a stranger with the link learns nothing. */
function Unusable({ email, onForget }: { email: string; onForget: () => void }) {
  const client = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const [problem, setProblem] = useState<ApiError | null>(null);

  async function switchAccount() {
    setLeaving(true);
    setProblem(null);
    try {
      await signOut(client, { keepInvitation: true });
    } catch (error) {
      setLeaving(false);
      if (!(error instanceof ApiError)) throw error;
      setProblem(error);
    }
  }

  return (
    <AuthCard focusTitle title="This invitation does not work for you">
      <div className="flex flex-col gap-2 wrap-anywhere">
        <p>
          You are signed in as <strong className="font-medium">{email}</strong>. An invitation opens
          only for the address it was sent to.
        </p>
        <p className="text-muted">
          If that is the right address, the invitation was used, withdrawn or replaced by a newer
          one, or it is more than 7 days old. Ask the person who invited you to send it again.
        </p>
      </div>
      <FormProblem error={problem} />
      <div className="flex flex-col gap-3">
        <Button size="lg" loading={leaving} onClick={switchAccount}>
          Use another account
        </Button>
        <Link
          href="/"
          onClick={onForget}
          className={buttonClass({ variant: "secondary", size: "lg" })}
        >
          Go to your organizations
        </Link>
      </div>
    </AuthCard>
  );
}
