"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FormProblem } from "@/components/auth/form-problem";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useSession } from "@/lib/auth/session";
import { useOrganization } from "@/lib/organization";
import { formatDay } from "../dates";
import { LoadError, LoadingRows, NotAllowed, Pager } from "../parts";
import { IdentityDialog } from "./identity-dialog";
import { ReplyLimit } from "./reply-limit";
import { posterPage, posterSchema, type Poster } from "./posters";

const PAGE_SIZE = 20;

export function Identities() {
  const { can } = useOrganization();
  return can("manage_team") || can("publish_replies") ? (
    <div className="flex flex-col gap-6">
      <IdentityList />
      {can("view_work") && <ReplyLimit />}
    </div>
  ) : (
    <NotAllowed who="Posting identities are for publishers, owners and admins." />
  );
}

function IdentityList() {
  const { id, can, apiPath } = useOrganization();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<
    { dialog: "add" } | { dialog: "edit" | "deactivate"; poster: Poster }
  >();
  const isManager = can("manage_team");
  const posters = useQuery({
    queryKey: ["organizations", id, "posters", { page }],
    queryFn: ({ signal }) =>
      api.get(apiPath("/posters"), posterPage, {
        signal,
        query: { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
      }),
    placeholderData: keepPreviousData,
  });
  const close = () => setOpen(undefined);
  const isEmpty = posters.data?.total === 0;
  // A publisher has one identity, their own.
  const addButton = posters.data && (isManager || isEmpty) && (
    <Button onClick={() => setOpen({ dialog: "add" })}>
      {isManager ? "Add an identity" : "Add your identity"}
    </Button>
  );

  return (
    <Card
      title="Posting identities"
      description="Who posts your replies, and from which Reddit account."
      actions={!isEmpty && addButton}
    >
      <div className="flex max-w-prose flex-col gap-2 text-muted">
        <p>
          <strong className="font-medium text-ink">
            Replies cannot mention your product until the person posting has a disclosure statement.
          </strong>{" "}
          It is one sentence that tells readers they work for you, such as “I work at Acme, so I’m
          biased.” It goes into every reply that mentions the product.
        </p>
        <p>
          People post by hand from their own account. We never ask for a Reddit password, so do not
          enter one anywhere here.
        </p>
      </div>
      {posters.isPending ? (
        <LoadingRows label="Loading posting identities" />
      ) : posters.isError ? (
        <LoadError title="Posting identities could not be loaded" query={posters} />
      ) : isEmpty ? (
        <EmptyState
          title={isManager ? "Nobody can post yet" : "You cannot post yet"}
          description={
            isManager
              ? "Add an identity for each publisher. They can also add their own."
              : "Add your name, Reddit username and disclosure statement first."
          }
          action={addButton}
        />
      ) : (
        <ul aria-label="Posting identities" className="flex flex-col">
          {posters.data.items.map((poster) => (
            <Identity
              key={poster.id}
              poster={poster}
              onEdit={() => setOpen({ dialog: "edit", poster })}
              onDeactivate={() => setOpen({ dialog: "deactivate", poster })}
            />
          ))}
        </ul>
      )}
      {posters.data && !posters.isError && (
        <Pager
          label="Pages of posting identities"
          page={page}
          pageSize={PAGE_SIZE}
          total={posters.data.total}
          onPageChange={setPage}
        />
      )}
      {open?.dialog === "add" && <IdentityDialog onClose={close} />}
      {open?.dialog === "edit" && <IdentityDialog poster={open.poster} onClose={close} />}
      {open?.dialog === "deactivate" && <DeactivateDialog poster={open.poster} onClose={close} />}
    </Card>
  );
}

function Identity({
  poster,
  onEdit,
  onDeactivate,
}: {
  poster: Poster;
  onEdit: () => void;
  onDeactivate: () => void;
}) {
  const { id, can, apiPath } = useOrganization();
  const { data: user } = useSession();
  const client = useQueryClient();
  const toast = useToast();
  const activate = useMutation({
    mutationFn: () => api.post(apiPath(`/posters/${poster.id}/activate`), posterSchema),
    onSuccess: () => {
      toast({ tone: "success", title: `Activated ${poster.name}` });
      return client.invalidateQueries({ queryKey: ["organizations", id, "posters"] });
    },
    onError: (error) =>
      toast({
        tone: "error",
        title: `${poster.name} was not activated`,
        description: error instanceof ApiError ? describeError(error) : undefined,
      }),
  });

  return (
    <li className="flex flex-col gap-3 border-t border-line py-4 first:border-t-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="flex flex-wrap items-center gap-2 font-semibold">
            <span className="min-w-0 wrap-anywhere">{poster.name}</span>
            {poster.user_id !== null && poster.user_id === user?.id && <Badge>You</Badge>}
            {!poster.active ? (
              <Badge>Deactivated</Badge>
            ) : poster.problem ? (
              <Badge tone="danger">Cannot post</Badge>
            ) : (
              <Badge tone="success">Ready to post</Badge>
            )}
          </h3>
          <p className="wrap-anywhere text-muted">
            {poster.job_title && `${poster.job_title}, `}u/{poster.reddit_username}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" aria-label={`Edit ${poster.name}`} onClick={onEdit}>
            Edit
          </Button>
          {poster.active ? (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Deactivate ${poster.name}`}
              onClick={onDeactivate}
            >
              Deactivate
            </Button>
          ) : (
            can("manage_team") && (
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Activate ${poster.name}`}
                loading={activate.isPending}
                onClick={() => activate.mutate()}
              >
                Activate
              </Button>
            )
          )}
        </div>
      </div>
      {poster.problem && (
        <p className={poster.active ? "text-danger-ink" : "text-muted"}>{poster.problem.message}</p>
      )}
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
        <dt className="text-muted">Disclosure statement</dt>
        <dd className="wrap-anywhere">{poster.disclosure ?? "None"}</dd>
        <dt className="text-muted">Reddit account</dt>
        <dd>{describeAccount(poster.account)}</dd>
      </dl>
    </li>
  );
}

function describeAccount(account: Poster["account"]) {
  if (!account) return "Age and karma not entered";
  const { age_days: age, karma } = account;
  const facts = [
    age !== null && `${age.toLocaleString()} ${age === 1 ? "day" : "days"} old`,
    karma !== null && `${karma.toLocaleString()} karma`,
  ].filter(Boolean);
  return `${facts.join(", ")}, as entered on ${formatDay(account.entered_on)}`;
}

function DeactivateDialog({ poster, onClose }: { poster: Poster; onClose: () => void }) {
  const { id, can, apiPath } = useOrganization();
  const client = useQueryClient();
  const toast = useToast();
  const deactivate = useMutation({
    mutationFn: () => api.post(apiPath(`/posters/${poster.id}/deactivate`), posterSchema),
    onSuccess: () => {
      toast({ tone: "success", title: `Deactivated ${poster.name}` });
      onClose();
      void client.invalidateQueries({ queryKey: ["organizations", id, "posters"] });
    },
  });

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={`Deactivate ${poster.name}?`}
      description={`Nobody can post as u/${poster.reddit_username} until it is activated again. ${
        can("manage_team") ? "Past replies stay." : "Only an owner or admin can do that."
      }`}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={deactivate.isPending}
            onClick={() => deactivate.mutate()}
          >
            Deactivate
          </Button>
        </>
      }
    >
      <FormProblem error={deactivate.error instanceof ApiError ? deactivate.error : null} />
    </Dialog>
  );
}
