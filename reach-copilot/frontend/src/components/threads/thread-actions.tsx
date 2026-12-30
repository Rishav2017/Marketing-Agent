"use client";

import { useMutation } from "@tanstack/react-query";
import { Bookmark, BookmarkX, CircleSlash, Ellipsis, RotateCcw, UserCheck, UserPlus } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { DropdownMenu, MenuItem } from "@/components/ui/dropdown-menu";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { IconButton } from "@/components/ui/icon-button";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useSession } from "@/lib/auth/session";
import { useOrganization } from "@/lib/organization";
import {
  threadSchema,
  useAssignableMembers,
  useRefreshThreads,
  useThreadsAddress,
  type Thread,
  type ThreadStatus,
} from "./thread-api";
import { threadTitle } from "./wording";

const DONE: Record<ThreadStatus, string> = {
  new: "Thread restored",
  saved: "Thread saved",
  dismissed: "Thread dismissed",
};

/** Changes the status. The caller asks first if that would delete pasted text. */
export function useChangeStatus(thread: Thread, onChanged?: () => void) {
  const { path } = useThreadsAddress(thread.id);
  const refresh = useRefreshThreads();
  const toast = useToast();
  return useMutation<Thread, ApiError, ThreadStatus>({
    mutationFn: (status) => api.patch(path, threadSchema, { status }),
    onSuccess: async (_, status) => {
      toast({
        tone: "success",
        title: thread.status === "saved" && status === "new" ? "No longer saved" : DONE[status],
        description: status === "dismissed" ? "You can restore it at any time." : undefined,
      });
      onChanged?.();
      await refresh();
    },
    onError: (error) =>
      toast({
        tone: "error",
        title: "The thread was not changed",
        description: describeError(error),
      }),
  });
}

function useAssign(thread: Thread) {
  const { path } = useThreadsAddress(thread.id);
  const refresh = useRefreshThreads();
  const toast = useToast();
  return useMutation<Thread, ApiError, string | null>({
    mutationFn: (userId) => api.put(`${path}/assignment`, threadSchema, { user_id: userId }),
    onSuccess: async ({ assignee }) => {
      toast({
        tone: "success",
        title: assignee ? `Assigned to ${assignee.name}` : "Assigned to nobody",
      });
      await refresh();
    },
  });
}

/** Whether this person may save, dismiss and assign threads. */
export function useCanSort() {
  const { can } = useOrganization();
  return can("manage_discovery") || can("edit_drafts");
}

/** Everything a person can decide about a thread, in a list or on its own page. */
export function ThreadActions({
  thread,
  onStatusChanged,
}: {
  thread: Thread;
  onStatusChanged?: () => void;
}) {
  const { data: me } = useSession();
  const { path } = useThreadsAddress(thread.id);
  const toast = useToast();
  const [open, setOpen] = useState<"assign" | "dismiss" | null>(null);
  const change = useChangeStatus(thread, onStatusChanged);
  const assign = useAssign(thread);
  const dismiss = useMutation<boolean, ApiError>({
    mutationFn: async () => {
      try {
        await api.get(`${path}/text`, z.unknown());
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === "no_thread_text") return false;
        throw error;
      }
    },
    // Dismissing deletes the pasted text for good, so ask only when there is some.
    onSuccess: (hasText) => (hasText ? setOpen("dismiss") : change.mutate("dismissed")),
    onError: (error) =>
      toast({ tone: "error", title: "The thread was not changed", description: describeError(error) }),
  });
  if (!useCanSort()) return null;
  const isMine = thread.assignee !== null && thread.assignee.user_id === me?.id;

  return (
    <>
      <DropdownMenu
        align="end"
        trigger={
          <IconButton
            label={`Actions for ${threadTitle(thread)}`}
            icon={<Ellipsis aria-hidden />}
            aria-busy={change.isPending || assign.isPending || dismiss.isPending || undefined}
          />
        }
      >
        {thread.status === "new" && (
          <MenuItem icon={<Bookmark aria-hidden />} onClick={() => change.mutate("saved")}>
            Save
          </MenuItem>
        )}
        {thread.status === "saved" && (
          <MenuItem icon={<BookmarkX aria-hidden />} onClick={() => change.mutate("new")}>
            Remove from saved
          </MenuItem>
        )}
        {!isMine && me && (
          <MenuItem
            icon={<UserCheck aria-hidden />}
            onClick={() =>
              assign.mutate(me.id, {
                onError: (error) =>
                  toast({
                    tone: "error",
                    title: "The thread was not assigned",
                    description: describeError(error),
                  }),
              })
            }
          >
            Assign to me
          </MenuItem>
        )}
        <MenuItem icon={<UserPlus aria-hidden />} onClick={() => setOpen("assign")}>
          Assign to…
        </MenuItem>
        {thread.status === "dismissed" ? (
          <MenuItem icon={<RotateCcw aria-hidden />} onClick={() => change.mutate("new")}>
            Restore
          </MenuItem>
        ) : (
          <MenuItem icon={<CircleSlash aria-hidden />} onClick={() => dismiss.mutate()}>
            Dismiss
          </MenuItem>
        )}
      </DropdownMenu>
      {open === "assign" && <AssignDialog thread={thread} onClose={() => setOpen(null)} />}
      <Dialog
        open={open === "dismiss"}
        onOpenChange={() => setOpen(null)}
        title="Dismiss this thread?"
        description="The post and comments someone pasted for it will be deleted for good. You can restore the thread later, but not its text."
        actions={
          <>
            <DialogClose>
              <Button variant="secondary">Keep it</Button>
            </DialogClose>
            <Button
              variant="danger"
              loading={change.isPending}
              onClick={() => change.mutate("dismissed", { onSettled: () => setOpen(null) })}
            >
              Dismiss and delete text
            </Button>
          </>
        }
      />
    </>
  );
}

const NOBODY = "nobody";

function AssignDialog({ thread, onClose }: { thread: Thread; onClose: () => void }) {
  const members = useAssignableMembers();
  const assign = useAssign(thread);
  const [chosen, setChosen] = useState(thread.assignee?.user_id ?? NOBODY);
  const options = [
    { value: NOBODY, label: "Nobody" },
    ...(members.data ?? []).map(({ user_id: value, name: label }) => ({ value, label })),
  ];
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title="Assign this thread"
      description={<span className="wrap-anywhere">{threadTitle(thread)}</span>}
      actions={
        <>
          <DialogClose>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <Button
            disabled={!members.data}
            loading={assign.isPending}
            onClick={() =>
              assign.mutate(chosen === NOBODY ? null : chosen, { onSuccess: onClose })
            }
          >
            Assign
          </Button>
        </>
      }
    >
      {members.data ? (
        <FormField label="Assign to">
          <Select options={options} value={chosen} onValueChange={setChosen} />
        </FormField>
      ) : members.error ? (
        <ErrorState
          title="Your team could not be loaded"
          description={describeError(members.error as ApiError)}
          onRetry={() => void members.refetch()}
          retrying={members.isFetching}
        />
      ) : (
        <Loading label="Loading your team">
          <Skeleton className="h-16 w-full" />
        </Loading>
      )}
      {assign.error && <Notice tone="danger">{describeError(assign.error)}</Notice>}
    </Dialog>
  );
}
