import { z } from "zod";
import { engineLook } from "../visibility/data";

// Follows src/reach_copilot/notifications/kinds.py.

const payload = z.object({
  count: z.number().optional().catch(undefined),
  community: z.string().nullish().catch(undefined),
  name: z.string().optional().catch(undefined),
  day: z.number().optional().catch(undefined),
  limit: z.string().optional().catch(undefined),
  percent_used: z.number().optional().catch(undefined),
  service: z.string().optional().catch(undefined),
  engine: z.string().optional().catch(undefined),
  // Becomes part of an address, so it must be an ID.
  thread_id: z.uuid().optional().catch(undefined),
  published_reply_id: z.uuid().optional().catch(undefined),
});

type Payload = z.infer<typeof payload>;

interface KindWords {
  /** In the list of preferences. */
  label: string;
  /** In a notification. */
  text: (payload: Payload) => string;
  /** The page of the organization where the person can act on it. */
  path: string | ((payload: Payload) => string);
}

function inCommunity({ community }: Payload) {
  return community ? ` in r/${community}` : "";
}

function toReply({ thread_id }: Payload) {
  return thread_id ? `/replies/${thread_id}` : "/replies";
}

function toPublished({ published_reply_id }: Payload) {
  return published_reply_id ? `/published/${published_reply_id}` : "/published";
}

const SERVICES: Record<string, string> = {
  ai: "The AI service",
  google_search: "Google search",
  research_tools: "Your research tools",
  embeddings: "The service that searches your knowledge base",
};

const KINDS: Record<string, KindWords> = {
  opportunities_found: {
    label: "New high-intent opportunities",
    text: ({ count }) =>
      count === 1
        ? "A scan found 1 new high-intent opportunity."
        : `A scan found ${count ?? "some"} new high-intent opportunities.`,
    path: "/opportunities",
  },
  thread_assigned: {
    label: "Threads assigned to you",
    text: (payload) => `A thread${inCommunity(payload)} was assigned to you.`,
    path: ({ thread_id }) => (thread_id ? `/opportunities/${thread_id}` : "/opportunities?assigned=me"),
  },
  drafts_ready: {
    label: "Drafts ready to review",
    text: (payload) => `Drafts for a thread${inCommunity(payload)} are ready to review.`,
    path: toReply,
  },
  approval_pending: {
    label: "Replies waiting for approval",
    text: (payload) => `A reply${inCommunity(payload)} is waiting for approval.`,
    path: toReply,
  },
  reply_approved: {
    label: "Your replies that were approved",
    text: (payload) => `Your reply${inCommunity(payload)} was approved. You can post it now.`,
    path: toReply,
  },
  reply_sent_back: {
    label: "Replies sent back",
    text: (payload) => `A reply${inCommunity(payload)} was sent back with a comment.`,
    path: toReply,
  },
  status_reminder: {
    label: "Reminders to check published replies",
    text: (payload) =>
      `Time to check a reply${inCommunity(payload)}, published ${payload.day === 7 ? "7 days" : "a day"} ago.`,
    path: toPublished,
  },
  reply_removed: {
    label: "Replies marked removed",
    text: (payload) => `A published reply${inCommunity(payload)} was marked removed.`,
    path: toPublished,
  },
  knowledge_failed: {
    label: "Knowledge sources that could not be read",
    text: ({ name }) => `The knowledge source “${name ?? "unnamed"}” could not be read.`,
    path: "/knowledge",
  },
  visibility_report_ready: {
    label: "New AI visibility reports",
    text: () => "A new AI visibility report is ready.",
    path: "/visibility",
  },
  visibility_engine_failed: {
    label: "AI engines that did not answer",
    text: ({ engine }) =>
      `${engine ? engineLook(engine).name : "An AI engine"} did not answer any question in an AI visibility check.`,
    path: "/visibility",
  },
  integration_failed: {
    label: "Outside services that stopped working",
    text: ({ service }) =>
      `${SERVICES[service ?? ""] ?? "An outside service"} is not answering, so some work was not done.`,
    path: "/integrations",
  },
  usage_limit: {
    label: "Usage limits",
    text: ({ limit, percent_used }) =>
      percent_used === undefined
        ? "Your organization is near or at a usage limit."
        : `Your organization has used ${percent_used}% of a limit: ${limit ?? "unnamed"}.`,
    path: "/settings/usage",
  },
};

/** A kind this version of the page does not know yet still shows up. */
export function kindLabel(kind: string) {
  return KINDS[kind]?.label ?? kind.replaceAll("_", " ");
}

export function describeNotification(kind: string, data: unknown) {
  const words = KINDS[kind];
  if (!words) return { text: kindLabel(kind), path: null };
  const details = payload.parse(data);
  const { text, path } = words;
  return { text: text(details), path: typeof path === "string" ? path : path(details) };
}
