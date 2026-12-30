import { z } from "zod";
import { counted, lists } from "../lists/lists";

export const entrySchema = z.object({
  id: z.string(),
  created_at: z.string(),
  actor_user_id: z.string().nullable(),
  actor_email: z.string().nullable(),
  action: z.string(),
  details: z.record(z.string(), z.unknown()),
});

export type Entry = z.infer<typeof entrySchema>;

const spaced = (name: string) => name.replaceAll("_", " ");

/** What happened, in words, for each action in src/reach_copilot/audit/actions.py. */
const actions: Record<string, { label: string; describe: (entry: Entry) => string }> = {
  organization_created: {
    label: "Organization created",
    describe: ({ details }) => `Created the organization ${text(details.name)}`,
  },
  organization_renamed: {
    label: "Organization renamed",
    describe: ({ details }) =>
      `Renamed the organization from ${text(details.old_name)} to ${text(details.new_name)}`,
  },
  member_invited: {
    label: "Person invited",
    describe: ({ details }) => `Invited ${text(details.email)} as ${names(details.roles)}`,
  },
  invitation_accepted: {
    label: "Invitation accepted",
    describe: ({ details }) => `Joined as ${names(details.roles)}`,
  },
  invitation_revoked: {
    label: "Invitation canceled",
    describe: ({ details }) => `Canceled the invitation of ${text(details.email)}`,
  },
  member_roles_changed: {
    label: "Roles changed",
    describe: ({ details }) =>
      `Changed the roles of ${text(details.email)} from ${names(details.old_roles)} to ${names(details.new_roles)}`,
  },
  member_removed: {
    label: "Person removed",
    describe: ({ details }) => `Removed ${text(details.email)}, who was ${names(details.roles)}`,
  },
  member_left: {
    label: "Person left",
    describe: ({ details }) => `Left the organization, as ${names(details.roles)}`,
  },
  poster_added: {
    label: "Posting identity added",
    describe: (entry) => `Added ${whose(entry)} posting identity`,
  },
  poster_changed: {
    label: "Posting identity changed",
    describe: (entry) => `Changed ${whose(entry)} posting identity: ${names(entry.details.fields)}`,
  },
  poster_deactivated: {
    label: "Posting identity deactivated",
    describe: (entry) => `Deactivated ${whose(entry)} posting identity`,
  },
  poster_activated: {
    label: "Posting identity activated",
    describe: (entry) => `Activated ${whose(entry)} posting identity`,
  },
  policy_confirmed: {
    label: "Subreddit rules confirmed",
    describe: ({ details }) => {
      const loosened = names(details.loosened);
      return `Confirmed version ${text(details.version)} of the rules for r/${text(details.subreddit)}${
        loosened ? `. It allows more than was recommended for: ${loosened}` : ""
      }`;
    },
  },
  scoring_weights_changed: {
    label: "Scoring changed",
    describe: () => "Changed how much each part of a thread's score counts",
  },
  plan_changed: {
    label: "Plan changed",
    describe: ({ details }) =>
      `Changed the plan from ${text(details.old_plan)} to ${text(details.new_plan)}`,
  },
  knowledge_source_added: {
    label: "Knowledge added",
    describe: ({ details }) => `Added a ${spaced(text(details.kind))} to the knowledge base`,
  },
  knowledge_source_removed: {
    label: "Knowledge removed",
    describe: ({ details }) => `Removed a ${spaced(text(details.kind))} from the knowledge base`,
  },
  subreddit_app_changed: {
    label: "Subreddit app changed",
    describe: ({ details }) =>
      details.enabled
        ? `Turned on the subreddit app for r/${text(details.subreddit)}`
        : "Turned off the subreddit app",
  },
  subreddit_faq_approved: {
    label: "Subreddit answer approved",
    describe: ({ details }) => `Approved version ${text(details.version)} of an answer for the subreddit app`,
  },
  subreddit_faq_removed: {
    label: "Subreddit answer removed",
    describe: () => "Removed an answer for the subreddit app",
  },
  subreddit_answers_exported: {
    label: "Subreddit answers prepared",
    describe: ({ details }) =>
      `Prepared the approved answers for the app in r/${text(details.subreddit)}`,
  },
  research_tool_added: {
    label: "Research tool added",
    describe: ({ details }) => `Added the research tool ${text(details.name)} at ${text(details.host)}`,
  },
  research_tool_signed_in: {
    label: "Research tool signed in",
    describe: ({ details }) => `Signed in to the research tool ${text(details.name)}`,
  },
  research_tool_put_first: {
    label: "Research tool put first",
    describe: ({ details }) => `Made ${text(details.name)} the first research tool to ask`,
  },
  research_tool_removed: {
    label: "Research tool removed",
    describe: ({ details }) => `Removed the research tool ${text(details.name)}`,
  },
  agent_task_started: {
    label: "Agent started",
    describe: ({ details }) => `Gave work to the agent ${spaced(text(details.agent))}`,
  },
  agent_draft_approved: {
    label: "Agent draft approved",
    describe: ({ details }) => `Approved a draft by the agent ${spaced(text(details.agent))}`,
  },
  agent_draft_rejected: {
    label: "Agent draft rejected",
    describe: ({ details }) => `Rejected a draft by the agent ${spaced(text(details.agent))}`,
  },
  agent_draft_opened: {
    label: "Agent draft opened",
    describe: ({ details }) => `Opened an approved draft by the agent ${spaced(text(details.agent))}`,
  },
  reply_submitted: {
    label: "Reply submitted",
    describe: () => "Submitted a reply for approval",
  },
  reply_approved: {
    label: "Reply approved",
    describe: () => "Approved a reply",
  },
  reply_sent_back: {
    label: "Reply sent back",
    describe: () => "Sent a reply back with a comment",
  },
  reply_request_ended: {
    label: "Approval ended",
    describe: ({ details }) =>
      `${details.was === "approved" ? "Ended the approval of a reply" : "Ended a request for approval"}: ${spaced(text(details.reason))}`,
  },
  reply_opened: {
    label: "Reply opened to post",
    describe: () => "Copied an approved reply to post it",
  },
  reply_published: {
    label: "Reply published",
    describe: () => "Marked a reply as published",
  },
  reply_limit_changed: {
    label: "Daily limit changed",
    describe: ({ details }) =>
      `Changed the daily limit of replies that name the product from ${text(details.old)} to ${text(details.new)}`,
  },
  style_example_switched: {
    label: "Style example changed",
    describe: ({ details }) =>
      details.on
        ? "Let the AI use a published reply as a style example"
        : "Stopped the AI from using a published reply as a style example",
  },
  result_added: {
    label: "Visits or leads added",
    describe: ({ details }) => `Added ${number(details)}`,
  },
  result_corrected: {
    label: "Visits or leads corrected",
    describe: ({ details }) => `Changed ${number(details.old)} to ${number(details.new)}`,
  },
  result_removed: {
    label: "Visits or leads removed",
    describe: ({ details }) => `Removed ${number(details)}`,
  },
  results_imported: {
    label: "Visits and leads imported",
    describe: ({ details }) =>
      `Imported ${text(details.visits)} visits and ${text(details.leads)} leads from a file`,
  },
  thread_assigned: {
    label: "Thread assigned",
    describe: ({ details, actor_user_id }) => {
      if (details.user_id == null) return "Left a thread without anyone assigned to it";
      return details.user_id === actor_user_id
        ? "Assigned a thread to themselves"
        : "Assigned a thread to another person";
    },
  },
  discovery_paused: { label: "Discovery paused", describe: () => "Paused discovery" },
  discovery_resumed: { label: "Discovery resumed", describe: () => "Resumed discovery" },
  scan_started: {
    label: "Scan started",
    describe: ({ details }) => `Started a ${text(details.kind)} scan`,
  },
  discovery_list_changed: {
    label: "Search list changed",
    describe: ({ details }) => {
      const words = Object.entries(lists).find(([name]) => name === details.list)?.[1];
      const change = spaced(text(details.change));
      const items = words ? counted(Number(details.count), words) : text(details.list);
      return `${change.charAt(0).toUpperCase()}${change.slice(1)} ${items}`;
    },
  },
  data_export_started: {
    label: "Data export started",
    describe: () => "Started an export of all data",
  },
  data_export_downloaded: {
    label: "Data export downloaded",
    describe: () => "Downloaded an export of all data",
  },
};

function text(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? String(value) : "unknown";
}

/** Such as "12 visits of 2026-12-31 (tagged link)". */
function number(value: unknown) {
  const { amount, metric, happened_on: day, evidence } = (value ?? {}) as Record<string, unknown>;
  return `${text(amount)} ${text(metric)} of ${text(day)} (${spaced(text(evidence))})`;
}

function names(value: unknown) {
  return Array.isArray(value) ? value.map((item) => spaced(text(item))).join(", ") : "";
}

function whose({ details, actor_user_id }: Entry) {
  return details.user_id != null && details.user_id === actor_user_id ? "their own" : "another person’s";
}

export const actionOptions = Object.entries(actions).map(([value, { label }]) => ({ value, label }));

export function describeEntry(entry: Entry) {
  if (Object.hasOwn(actions, entry.action)) return actions[entry.action].describe(entry);
  const words = spaced(entry.action);
  return words.charAt(0).toUpperCase() + words.slice(1);
}
