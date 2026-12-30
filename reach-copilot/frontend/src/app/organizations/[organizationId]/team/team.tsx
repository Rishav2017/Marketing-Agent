"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { z } from "zod";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { Pager } from "@/components/pager";
import { RoleBadges } from "@/components/role-badges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { continueAt, useSession } from "@/lib/auth/session";
import { formatDate } from "@/lib/format-date";
import { useOrganization } from "@/lib/organization";
import { ROLES, roleSchema } from "@/lib/roles";
import { ConfirmDialog, InviteDialog, RolesDialog } from "./dialogs";
import {
  invitationSchema,
  PAGE_SIZE,
  useInvitations,
  useMembers,
  useRefreshTeam,
  type Invitation,
  type Member,
} from "./requests";

type OpenDialog =
  | { kind: "invite" }
  | { kind: "leave" }
  | { kind: "roles"; member: Member }
  | { kind: "remove"; member: Member }
  | { kind: "withdraw"; invitation: Invitation };

type Open = (dialog: OpenDialog) => void;

export function Team() {
  const { name, can } = useOrganization();
  const mayManage = can("manage_team");
  // Kept here, not in a row, so a refusal stays readable when the row goes away.
  const [dialog, setDialog] = useState<OpenDialog | null>(null);

  return (
    <>
      <PageHeader
        title="Team"
        description={
          mayManage
            ? `Who can work in ${name}, and what they may do.`
            : `Who can work in ${name}. Owners and admins can change the team.`
        }
        actions={
          mayManage && <Button onClick={() => setDialog({ kind: "invite" })}>Invite someone</Button>
        }
      />
      <div className="flex flex-col gap-6">
        <Members onOpen={setDialog} />
        {mayManage && <Invitations onOpen={setDialog} />}
        <RoleGuide />
      </div>
      {dialog && <TeamDialog dialog={dialog} onClose={() => setDialog(null)} />}
    </>
  );
}

function TeamDialog({ dialog, onClose }: { dialog: OpenDialog; onClose: () => void }) {
  const { name, apiPath } = useOrganization();
  const toast = useToast();

  switch (dialog.kind) {
    case "invite":
      return <InviteDialog onClose={onClose} />;
    case "roles":
      return <RolesDialog member={dialog.member} onClose={onClose} />;
    case "remove": {
      const { member } = dialog;
      return (
        <ConfirmDialog
          title="Remove this person?"
          description={`${member.name} loses access to ${name} at once. Open invitations they sent stop working.`}
          button="Remove"
          action={async () => {
            await api.delete(apiPath(`/members/${member.id}`), z.undefined());
            toast({ tone: "success", title: "Removed from the team", description: member.name });
          }}
          onClose={onClose}
        />
      );
    }
    case "withdraw": {
      const { invitation } = dialog;
      return (
        <ConfirmDialog
          title="Withdraw this invitation?"
          description={`The link sent to ${invitation.email} stops working.`}
          button="Withdraw"
          action={async () => {
            await api.delete(apiPath(`/invitations/${invitation.id}`), z.undefined());
            toast({
              tone: "success",
              title: "Invitation withdrawn",
              description: invitation.email,
            });
          }}
          onClose={onClose}
        />
      );
    }
    case "leave":
      return (
        <ConfirmDialog
          title={`Leave ${name}?`}
          description="You lose access at once. Open invitations you sent stop working. To come back, you need a new invitation."
          button="Leave"
          action={async () => {
            await api.post(apiPath("/leave"), z.undefined());
            await continueAt("/");
          }}
          onClose={onClose}
        />
      );
  }
}

function Members({ onOpen }: { onOpen: Open }) {
  const [page, setPage] = useState(1);
  const members = useMembers(page);
  const { can, roles } = useOrganization();
  const { data: user } = useSession();

  return (
    <TeamList
      title="Members"
      list={members}
      page={page}
      onPage={setPage}
      renderItem={(member) => {
        const isSelf = member.user_id === user?.id;
        const mayChange =
          can("manage_team") && (roles.includes("owner") || !member.roles.includes("owner"));
        return (
          <Row
            key={member.id}
            name={isSelf ? `${member.name} (you)` : member.name}
            detail={`Joined ${formatDate(member.joined_at)}`}
            badges={<RoleBadges roles={member.roles} />}
          >
            {mayChange && (
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Change roles of ${member.name}`}
                onClick={() => onOpen({ kind: "roles", member })}
              >
                Change roles
              </Button>
            )}
            {isSelf ? (
              <Button size="sm" variant="secondary" onClick={() => onOpen({ kind: "leave" })}>
                Leave
              </Button>
            ) : (
              mayChange && (
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Remove ${member.name}`}
                  onClick={() => onOpen({ kind: "remove", member })}
                >
                  Remove
                </Button>
              )
            )}
          </Row>
        );
      }}
    />
  );
}

function Invitations({ onOpen }: { onOpen: Open }) {
  const [page, setPage] = useState(1);
  const invitations = useInvitations(page);

  return (
    <TeamList
      title="Open invitations"
      list={invitations}
      page={page}
      onPage={setPage}
      empty={
        <EmptyState
          title="No open invitations"
          description="People you invite are listed here until they join."
        />
      }
      renderItem={(invitation) => (
        <InvitationRow key={invitation.id} invitation={invitation} onOpen={onOpen} />
      )}
    />
  );
}

function InvitationRow({ invitation, onOpen }: { invitation: Invitation; onOpen: Open }) {
  const { roles, apiPath } = useOrganization();
  const refresh = useRefreshTeam();
  const toast = useToast();
  const { id, email } = invitation;
  const sendAgain = useMutation({
    mutationFn: () => api.post(apiPath(`/invitations/${id}/resend`), invitationSchema),
    onSuccess: () =>
      toast({
        tone: "success",
        title: "Invitation sent again",
        description: `The earlier link to ${email} no longer works.`,
      }),
    onError: (error) =>
      toast({
        tone: "error",
        title: "The invitation was not sent",
        description: error instanceof ApiError ? describeError(error) : "Please try again.",
      }),
    onSettled: refresh,
  });
  const [now] = useState(() => Date.now());
  const expired = Date.parse(invitation.expires_at) <= now;
  const mayChange = roles.includes("owner") || !invitation.roles.includes("owner");

  return (
    <Row
      name={email}
      detail={`${expired ? "Stopped working on" : "Works until"} ${formatDate(invitation.expires_at)}`}
      badges={
        <>
          {expired && <Badge tone="warning">Expired</Badge>}
          <RoleBadges roles={invitation.roles} />
        </>
      }
    >
      {mayChange && (
        <>
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Send again to ${email}`}
            loading={sendAgain.isPending}
            onClick={() => sendAgain.mutate()}
          >
            Send again
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Withdraw invitation to ${email}`}
            onClick={() => onOpen({ kind: "withdraw", invitation })}
          >
            Withdraw
          </Button>
        </>
      )}
    </Row>
  );
}

function Row(props: { name: string; detail: string; badges: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-4 first:border-t-0 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="font-medium wrap-anywhere">{props.name}</p>
        <div className="flex flex-wrap items-center gap-1.5">{props.badges}</div>
        <p className="text-small text-muted">{props.detail}</p>
      </div>
      <div className="flex flex-wrap gap-2">{props.children}</div>
    </li>
  );
}

interface TeamListProps<Item> {
  title: string;
  list: {
    data?: { items: Item[]; total: number };
    error: Error | null;
    isFetching: boolean;
    isPlaceholderData: boolean;
    refetch: () => unknown;
  };
  page: number;
  onPage: (page: number) => void;
  empty?: ReactNode;
  renderItem: (item: Item) => ReactNode;
}

function TeamList<Item>({ title, list, page, onPage, empty, renderItem }: TeamListProps<Item>) {
  const { data } = list;
  // The last page can become empty when people are removed.
  const pastTheEnd = !list.isPlaceholderData && data?.items.length === 0 && page > 1;
  useEffect(() => {
    if (pastTheEnd) onPage(page - 1);
  }, [pastTheEnd, page, onPage]);

  let content: ReactNode;
  if (data && data.total === 0) content = empty;
  else if (data) content = <ul>{data.items.map(renderItem)}</ul>;
  else if (list.error) {
    content = <LoadProblem title={`${title} could not be loaded`} query={list} />;
  } else {
    content = (
      <Loading label={`Loading ${title.toLowerCase()}`}>
        <div className="flex flex-col gap-3">
          <Skeleton className="h-5 w-3/5" />
          <Skeleton className="h-5 w-2/5" />
          <Skeleton className="h-5 w-1/2" />
        </div>
      </Loading>
    );
  }

  return (
    <Card title={title}>
      {content}
      {data && (
        <Pager
          label={`Pages of ${title.toLowerCase()}`}
          page={page}
          pageSize={PAGE_SIZE}
          total={data.total}
          onChange={onPage}
        />
      )}
    </Card>
  );
}

function RoleGuide() {
  return (
    <Card title="What each role can do" description="A person can have several roles.">
      <dl className="flex flex-col gap-3">
        {roleSchema.options.map((role) => (
          <div key={role}>
            <dt className="font-medium">{ROLES[role].label}</dt>
            <dd className="text-muted">{ROLES[role].description}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
