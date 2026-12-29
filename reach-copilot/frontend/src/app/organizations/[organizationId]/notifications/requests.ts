import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { z } from "zod";
import { useToast } from "@/components/ui/toast";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";

const pageSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      payload: z.record(z.string(), z.unknown()),
      created_at: z.string(),
      read_at: z.string().nullable(),
    }),
  ),
  next_cursor: z.string().nullable(),
});

export type Notification = z.infer<typeof pageSchema>["items"][number];

const deliverySchema = z.enum(["off", "in_app", "in_app_and_email"]);
export type Delivery = z.infer<typeof deliverySchema>;

const preferenceSchema = z.object({ kind: z.string(), delivery: deliverySchema });
const preferencesSchema = z.object({ items: z.array(preferenceSchema) });
export type Preference = z.infer<typeof preferenceSchema>;

function useKeys() {
  const all = ["organizations", useOrganization().id, "notifications"];
  return {
    all,
    list: (unread: boolean) => [...all, "list", { unread }],
    unreadCount: [...all, "unread-count"],
    preferences: [...all, "preferences"],
  };
}

function useShowProblem() {
  const toast = useToast();
  return (title: string) => (error: Error) =>
    toast({
      tone: "error",
      title,
      description: error instanceof ApiError ? describeError(error) : "Please try again.",
    });
}

export function useNotifications(unread: boolean) {
  const { apiPath } = useOrganization();
  return useInfiniteQuery({
    queryKey: useKeys().list(unread),
    queryFn: ({ pageParam, signal }) =>
      api.get(apiPath("/notifications"), pageSchema, {
        query: { unread, cursor: pageParam },
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
  });
}

export function useUnreadCount() {
  const { apiPath } = useOrganization();
  return useQuery({
    queryKey: useKeys().unreadCount,
    queryFn: ({ signal }) =>
      api.get(apiPath("/notifications/unread-count"), z.object({ unread: z.number() }), { signal }),
  });
}

/** Refreshes the lists here and the count in the header. */
function useRefresh() {
  const client = useQueryClient();
  const { all } = useKeys();
  return () => client.invalidateQueries({ queryKey: all });
}

export function useMarkRead() {
  const { apiPath } = useOrganization();
  return useMutation({
    mutationFn: (id: string) => api.post(apiPath(`/notifications/${id}/read`), z.undefined()),
    onSuccess: useRefresh(),
    onError: useShowProblem()("Not marked as read"),
  });
}

export function useMarkAllRead() {
  const { apiPath } = useOrganization();
  const refresh = useRefresh();
  const toast = useToast();
  return useMutation({
    mutationFn: () => api.post(apiPath("/notifications/read-all"), z.undefined()),
    onSuccess: () => {
      toast({ tone: "success", title: "All notifications are marked as read" });
      return refresh();
    },
    onError: useShowProblem()("Not marked as read"),
  });
}

export function usePreferences() {
  const { apiPath } = useOrganization();
  return useQuery({
    queryKey: useKeys().preferences,
    queryFn: ({ signal }) =>
      api.get(apiPath("/notifications/preferences"), preferencesSchema, { signal }),
  });
}

export function useChangePreference(kind: string) {
  const { id, apiPath } = useOrganization();
  const client = useQueryClient();
  const { preferences } = useKeys();
  const toast = useToast();
  const showProblem = useShowProblem();
  return useMutation({
    // Quick changes are saved in the order they were made.
    scope: { id: `notification-preference-${id}-${kind}` },
    mutationFn: (delivery: Delivery) =>
      api.put(apiPath(`/notifications/preferences/${kind}`), preferenceSchema, { delivery }),
    onSuccess: (saved) => {
      client.setQueryData<z.infer<typeof preferencesSchema>>(
        preferences,
        (data) =>
          data && { items: data.items.map((item) => (item.kind === saved.kind ? saved : item)) },
      );
      toast({ tone: "success", title: "Saved" });
    },
    onError: showProblem("Your choice was not saved"),
  });
}
