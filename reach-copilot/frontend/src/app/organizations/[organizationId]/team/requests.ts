import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "@/lib/api/client";
import { useOrganization } from "@/lib/organization";
import { roleSchema } from "@/lib/roles";

export const PAGE_SIZE = 50;

export const memberSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  name: z.string(),
  roles: z.array(roleSchema),
  joined_at: z.string(),
});

export const invitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  roles: z.array(roleSchema),
  created_at: z.string(),
  expires_at: z.string(),
});

export type Member = z.infer<typeof memberSchema>;
export type Invitation = z.infer<typeof invitationSchema>;

function pageOf<Item extends z.ZodType>(item: Item) {
  return z.object({ items: z.array(item), total: z.number() });
}

function useTeamList<Item extends z.ZodType>(name: "members" | "invitations", item: Item, page: number) {
  const { id, apiPath } = useOrganization();
  return useQuery({
    queryKey: ["organizations", id, "team", name, page],
    queryFn: ({ signal }) =>
      api.get(apiPath(`/${name}`), pageOf(item), {
        query: { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
        signal,
      }),
    placeholderData: keepPreviousData,
  });
}

export const useMembers = (page: number) => useTeamList("members", memberSchema, page);
export const useInvitations = (page: number) =>
  useTeamList("invitations", invitationSchema, page);

/** Call after every change, also a refused one: someone else may have changed the team. */
export function useRefreshTeam() {
  const client = useQueryClient();
  const { id } = useOrganization();
  return () => {
    void client.invalidateQueries({ queryKey: ["organizations", id, "team"] });
    // The person's own roles may have changed.
    void client.invalidateQueries({ queryKey: ["session"] });
  };
}
