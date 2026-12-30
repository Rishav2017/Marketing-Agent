"use client";

import Link from "next/link";
import { useState } from "react";
import { FormProblem } from "@/components/auth/form-problem";
import { LoadProblem } from "@/components/load-problem";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { linkClass } from "@/components/ui/link-class";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { ApiError } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { describeNotification, kindLabel } from "./kinds";
import {
  useChangePreference,
  useMarkAllRead,
  useMarkRead,
  useNotifications,
  usePreferences,
  useUnreadCount,
  type Delivery,
  type Notification,
  type Preference,
} from "./requests";

/** The backend stops counting here. */
const MAX_COUNT = 100;

const DELIVERIES: { value: Delivery; label: string }[] = [
  { value: "in_app_and_email", label: "In the app and by email" },
  { value: "in_app", label: "In the app" },
  { value: "off", label: "Off" },
];

export function Notifications() {
  const { name } = useOrganization();
  const [tab, setTab] = useState("all");
  const unread = useUnreadCount().data?.unread ?? 0;
  const markAll = useMarkAllRead();

  return (
    <>
      <PageHeader
        title="Notifications"
        description={`What needs your attention in ${name}. Notifications are kept for 90 days.`}
        actions={
          tab !== "preferences" &&
          (unread > 0 || markAll.isPending) && (
            <Button variant="secondary" loading={markAll.isPending} onClick={() => markAll.mutate()}>
              Mark all as read
            </Button>
          )
        }
      />
      <Tabs
        label="Notifications"
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: "all", label: "All", content: <NotificationList unread={false} /> },
          {
            value: "unread",
            label: unread ? `Unread (${unread >= MAX_COUNT ? "99+" : unread})` : "Unread",
            content: <NotificationList unread />,
          },
          { value: "preferences", label: "Preferences", content: <Preferences /> },
        ]}
      />
    </>
  );
}

function ListLoading({ label }: { label: string }) {
  return (
    <Loading label={label}>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-5 w-4/5" />
        <Skeleton className="h-5 w-3/5" />
        <Skeleton className="h-5 w-2/3" />
      </div>
    </Loading>
  );
}

function NotificationList({ unread }: { unread: boolean }) {
  const list = useNotifications(unread);
  const { data, error } = list;

  if (!data) {
    return (
      <Card>
        {error ? (
          <LoadProblem title="Your notifications could not be loaded" query={list} />
        ) : (
          <ListLoading label="Loading notifications" />
        )}
      </Card>
    );
  }

  const items = data.pages.flatMap((page) => page.items);
  if (items.length === 0) {
    return (
      <Card>
        <EmptyState
          title={unread ? "Nothing unread" : "No notifications yet"}
          description={
            unread
              ? "You have seen everything."
              : "You will hear here about new opportunities, drafts, approvals and problems."
          }
        />
      </Card>
    );
  }

  // The notification the next page starts after can be gone. Then only a fresh start helps.
  const startAgain = error instanceof ApiError && error.code === "invalid_cursor";
  return (
    <Card>
      <ul>
        {items.map((notification) => (
          <NotificationRow key={notification.id} notification={notification} />
        ))}
      </ul>
      {list.isFetchNextPageError && error instanceof ApiError && <FormProblem error={error} />}
      {list.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            loading={list.isFetchingNextPage}
            onClick={() => void (startAgain ? list.refetch() : list.fetchNextPage())}
          >
            {startAgain ? "Load the list again" : "Show older ones"}
          </Button>
        </div>
      )}
    </Card>
  );
}

function NotificationRow({ notification }: { notification: Notification }) {
  const { pagePath } = useOrganization();
  const markRead = useMarkRead();
  const { id, kind, payload, created_at: createdAt, read_at: readAt } = notification;
  const { text, path } = describeNotification(kind, payload);

  function open() {
    if (!readAt) markRead.mutate(id);
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-4 first:border-t-0 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="wrap-anywhere">
          {path ? (
            <Link href={pagePath(path)} onClick={open} className={linkClass}>
              {text}
            </Link>
          ) : (
            text
          )}
        </p>
        <p className="flex flex-wrap items-center gap-2 text-small text-muted">
          <time dateTime={createdAt}>
            {new Date(createdAt).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </time>
          {!readAt && <Badge tone="accent">Unread</Badge>}
        </p>
      </div>
      {!readAt && (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Mark as read: ${text}`}
          loading={markRead.isPending}
          onClick={() => markRead.mutate(id)}
        >
          Mark as read
        </Button>
      )}
    </li>
  );
}

function Preferences() {
  const preferences = usePreferences();

  return (
    <Card
      title="How you want to hear about things"
      description="These choices are yours alone and count for this organization. You see the kinds your roles receive."
    >
      {preferences.data ? (
        <div className="flex max-w-form flex-col gap-4">
          {preferences.data.items.map((preference) => (
            <PreferenceField key={preference.kind} preference={preference} />
          ))}
        </div>
      ) : preferences.error ? (
        <LoadProblem title="Your preferences could not be loaded" query={preferences} />
      ) : (
        <ListLoading label="Loading preferences" />
      )}
    </Card>
  );
}

function PreferenceField({ preference: { kind, delivery } }: { preference: Preference }) {
  const change = useChangePreference(kind);
  return (
    <FormField label={kindLabel(kind)}>
      <Select
        options={DELIVERIES}
        value={change.isPending ? change.variables : delivery}
        onValueChange={(next) => change.mutate(next)}
      />
    </FormField>
  );
}
