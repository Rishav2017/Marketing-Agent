import { z } from "zod";

export const roleSchema = z.enum([
  "owner",
  "admin",
  "researcher",
  "reviewer",
  "publisher",
  "analyst",
]);

export type Role = z.infer<typeof roleSchema>;

/** In words, what src/reach_copilot/organizations/permissions.py lets each role do. */
export const ROLES: Record<Role, { label: string; description: string }> = {
  owner: {
    label: "Owner",
    description: "Can do everything, including billing and deleting the organization.",
  },
  admin: {
    label: "Admin",
    description: "Manages the team, settings, integrations and limits, and approves subreddit rules.",
  },
  researcher: {
    label: "Researcher",
    description: "Finds threads, and looks after the keywords and the knowledge base.",
  },
  reviewer: { label: "Reviewer", description: "Writes, edits and approves reply drafts." },
  publisher: {
    label: "Publisher",
    description: "Posts approved replies themselves and records how they do.",
  },
  analyst: {
    label: "Analyst",
    description: "Sees and exports analytics, but not threads or drafts.",
  },
};
