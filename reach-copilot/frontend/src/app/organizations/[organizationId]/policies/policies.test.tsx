import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { renderInOrganization } from "@/test/organization";
import { SubredditRules } from "./[subreddit]/subreddit-rules";
import { Policies } from "./policies";

const push = vi.fn();
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ push }),
}));

const OWNER: Permission[] = ["view_work", "propose_policies", "approve_policies"];
const RESEARCHER: Permission[] = ["view_work", "propose_policies"];
const ADMIN: Permission[] = ["view_work", "approve_policies"];

const RULES = "Self-promotion is fine in comments.\nNo <b>links</b>.";
const none = { status: "not_stated", value: null, quotes: [] };
const policy = {
  strictness: { value: "moderate", quotes: [] },
  outcome: { value: "help_only", quotes: [] },
  mention_conditions: [],
  self_promotion_limits: [],
  promotional_thread: null,
  ai_content: { value: "unclear", quotes: [] },
  disclosure: { value: "not_stated", quotes: [] },
  disclosure_details: [],
  links: { value: "banned", quotes: ["No <b>links</b>."] },
  link_conditions: [],
  min_account_age_days: none,
  min_karma: none,
};
const proposal = {
  id: "p1",
  subreddit: "saas",
  status: "ready",
  created_at: "2026-12-20T10:00:00Z",
  proposed_by: "ann@example.com",
  rules_text: RULES,
  recommendation: {
    policy,
    reasons: [{ topic: "ai_content", message: "The rules do not say.", needs_review: true }],
  },
  message: null,
};
const open = { id: "p1", status: "ready", created_at: proposal.created_at };
const nothing = {
  subreddit: "saas",
  listed: true,
  state: "none",
  version: 0,
  last_reviewed_at: null,
  recheck_due_at: null,
  outcome: null,
  ai_content: null,
  open_proposal: null,
  current: null,
  terms: {
    mode: "not_confirmed",
    may_mention_product: false,
    links_allowed: false,
    always_disclose: true,
    mention_needs_promotional_thread: false,
    promotional_thread: null,
    reason: "An Admin has not confirmed this subreddit's policy yet.",
  },
};
const version = {
  version: 1,
  outcome: "help_only",
  confirmed_by: "bob@example.com",
  last_reviewed_at: "2026-08-01T10:00:00Z",
  proposal_id: "p1",
  policy,
  notes: {},
  rules_text: RULES,
};
const confirmed = {
  ...nothing,
  state: "recheck_due",
  version: 1,
  last_reviewed_at: version.last_reviewed_at,
  recheck_due_at: "2026-10-30T10:00:00Z",
  outcome: "help_only",
  ai_content: "unclear",
  current: version,
  terms: { ...nothing.terms, mode: "human_written_only", reason: "It is unclear." },
};
const waiting = { ...nothing, state: "proposed", open_proposal: open };

type Answer = [status: number, body: unknown];
let answers: Record<string, Answer>;
let sent: { address: string; body: unknown }[];

/** Answers by method and the end of the path, for example "GET /policies/saas". */
beforeEach(() => {
  answers = {
    "GET /policies/saas/versions": [200, { items: [], total: 0 }],
    "GET /policies/saas/proposals/p1": [200, proposal],
  };
  sent = [];
  vi.stubGlobal("fetch", async (url: string, { method, body }: RequestInit) => {
    const address = `${method} ${url.replace(/^.*?(?=\/policies)/, "").split("?")[0]}`;
    sent.push({ address: `${method} ${url}`, body: body ? JSON.parse(String(body)) : null });
    const [status, answer] = answers[address] ?? [404, {}];
    return new Response(JSON.stringify(answer), { status });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  push.mockReset();
});

function failure(code: string, message: string, fields?: { field: string; message: string }[]) {
  return { error: { code, message, fields } };
}

function show(permissions: Permission[], view?: unknown) {
  if (view) answers["GET /policies/saas"] = [200, view];
  renderInOrganization(<SubredditRules subreddit="saas" />, permissions);
}

async function startReview() {
  await userEvent.click(await screen.findByRole("button", { name: "Review and confirm" }));
}

function posted() {
  return sent.filter(({ address }) => address.startsWith("POST"));
}

it("lists subreddits with what each policy allows", async () => {
  answers["GET /policies"] = [
    200,
    { items: [confirmed, { ...nothing, subreddit: "startups" }], total: 2 },
  ];
  renderInOrganization(<Policies />, OWNER);

  const row = (await screen.findByRole("link", { name: "r/saas" })).closest("tr")!;
  expect(row).toHaveTextContent("Re-check due");
  expect(row).toHaveTextContent("AI writing unclear: a person must write");
  const other = screen.getByRole("link", { name: "r/startups" }).closest("tr")!;
  expect(other).toHaveTextContent("Nothing can be drafted");
  await expectNoAccessibilityProblems();

  await userEvent.type(screen.getByLabelText("Search subreddits"), "sa");
  await waitFor(() => expect(sent.at(-1)?.address).toContain("search=sa&page=1"));
});

it("explains an empty list and opens any subreddit", async () => {
  answers["GET /policies"] = [200, { items: [], total: 0 }];
  renderInOrganization(<Policies />, OWNER);
  expect(await screen.findByText("No subreddits yet")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Open a subreddit" }));
  const name = screen.getByLabelText("Subreddit");
  await userEvent.type(name, "two words{Enter}");
  expect(screen.getByText("Enter a subreddit name, such as r/SaaS.")).toBeInTheDocument();
  await userEvent.clear(name);
  await userEvent.type(name, "https://www.reddit.com/r/SaaS/about/{Enter}");
  expect(push).toHaveBeenCalledWith(expect.stringMatching(/\/policies\/saas$/));
});

it("offers a retry when the list cannot be loaded, and hides it from an Analyst", async () => {
  answers["GET /policies"] = [403, failure("forbidden", "No access")];
  renderInOrganization(<Policies />, OWNER);
  answers["GET /policies"] = [200, { items: [nothing], total: 1 }];
  await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("link", { name: "r/saas" })).toBeInTheDocument();

  sent = [];
  renderInOrganization(<Policies />, []);
  expect(screen.getByText("Your role cannot see subreddit rules")).toBeInTheDocument();
  expect(sent).toEqual([]);
});

it("lets a Researcher paste rules and says that nothing is allowed yet", async () => {
  show(RESEARCHER, nothing);
  expect(
    await screen.findByText("No confirmed policy: nothing can be drafted here."),
  ).toBeInTheDocument();
  expect(screen.getByText("Only an Owner or an Admin can confirm a policy.")).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  const send = screen.getByRole("button", { name: "Let the AI read them" });
  await userEvent.click(send);
  expect(screen.getByText(/Paste the rules, or tick the box/)).toBeInTheDocument();
  expect(posted()).toEqual([]);

  const pending = { ...proposal, status: "pending", recommendation: null };
  answers["POST /policies/saas/proposals"] = [202, pending];
  answers["GET /policies/saas/proposals/p1"] = [200, pending];
  answers["GET /policies/saas"] = [200, { ...waiting, open_proposal: { ...open, status: "pending" } }];
  await userEvent.type(screen.getByLabelText("Rules"), "Be kind.");
  await userEvent.click(send);
  expect(await screen.findByText(/You can leave this page/)).toBeInTheDocument();
  expect(posted()[0]?.body).toEqual({ rules_text: "Be kind." });
});

it("shows a Researcher the suggestion without a way to confirm it", async () => {
  show(RESEARCHER, waiting);
  expect(await screen.findByText("Needs a person to decide.")).toBeInTheDocument();
  // Outside text stays text.
  expect(screen.getByText("No <b>links</b>.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Review and confirm" })).not.toBeInTheDocument();
});

it("tells an Admin who can paste rules, and lets them write a policy when the AI failed", async () => {
  answers["GET /policies/saas/proposals/p1"] = [
    200,
    { ...proposal, status: "failed", message: "The AI could not read these rules." },
  ];
  show(ADMIN, waiting);
  expect(await screen.findByText("Only an Owner or a Researcher can paste rules.")).toBeVisible();
  await userEvent.click(await screen.findByRole("button", { name: "Write the policy by hand" }));
  expect(screen.getByText("The AI could not read these rules.")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "AI-written content" })).toHaveTextContent(
    "Unclear: treated as not allowed",
  );
  await expectNoAccessibilityProblems();
});

it("sends an Admin's changes, and shows refusals beside their topic", async () => {
  show(OWNER, waiting);
  await startReview();

  const links = screen.getByRole("group", { name: "Links" });
  expect(within(links).queryByLabelText(/Reason/)).not.toBeInTheDocument();
  await userEvent.click(within(links).getByRole("combobox"));
  await userEvent.click(await screen.findByRole("option", { name: "Allowed" }));

  answers["POST /policies/saas/proposals/p1/confirm"] = [
    422,
    failure("validation_error", "Not valid", [
      { field: "policy.links", message: "This is less strict than recommended. Write down why." },
    ]),
  ];
  await userEvent.click(screen.getByRole("button", { name: "Confirm policy" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Links: This is less strict");
  expect(links).toHaveTextContent("This is less strict than recommended.");

  await userEvent.type(within(links).getByLabelText(/Reason/), "A moderator agreed.");
  answers["POST /policies/saas/proposals/p1/confirm"] = [201, version];
  answers["GET /policies/saas"] = [200, confirmed];
  await userEvent.click(screen.getByRole("button", { name: "Confirm policy" }));
  expect(await screen.findByText("Policy confirmed")).toBeInTheDocument();
  expect(posted().at(-1)?.body).toEqual({
    version: 0,
    policy: { ...policy, links: { ...policy.links, value: "allowed" } },
    notes: { links: "A moderator agreed." },
  });
});

it("asks for the missing half of a condition before sending", async () => {
  show(OWNER, waiting);
  await startReview();
  const conditions = screen.getByRole("group", { name: "Conditions for a mention" });
  await userEvent.click(within(conditions).getByRole("button", { name: "Add one" }));
  await userEvent.type(within(conditions).getByLabelText("In plain words"), "Only in comments");
  await userEvent.click(screen.getByRole("button", { name: "Confirm policy" }));
  expect(conditions).toHaveTextContent("Write both the text and the rule text it comes from.");
  expect(posted()).toEqual([]);
});

it("does not save over a policy that someone else confirmed first", async () => {
  show(OWNER, waiting);
  await startReview();
  answers["POST /policies/saas/proposals/p1/confirm"] = [
    409,
    failure("policy_changed", "Someone else confirmed this policy."),
  ];
  await userEvent.click(screen.getByRole("button", { name: "Confirm policy" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Someone else confirmed this policy.");
  expect(screen.queryByRole("button", { name: "Confirm policy" })).not.toBeInTheDocument();

  answers["GET /policies/saas"] = [200, confirmed];
  await userEvent.click(screen.getByRole("button", { name: "Load the latest version" }));
  expect(await screen.findByText(/^Version 1, reviewed on/)).toBeInTheDocument();
});

it("asks before discarding changes", async () => {
  show(OWNER, waiting);
  await startReview();
  const links = screen.getByRole("group", { name: "Links" });
  await userEvent.click(within(links).getByRole("button", { name: "Remove rule text" }));
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await userEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
  expect(await screen.findByRole("button", { name: "Review and confirm" })).toBeInTheDocument();
});

it("prompts for a re-check, starts it from the policy in force and shows the history", async () => {
  answers["GET /policies/saas/versions"] = [200, { items: [version], total: 1 }];
  answers["GET /policies/saas/versions/1"] = [200, version];
  show(OWNER, { ...confirmed, current: { ...version, notes: { links: "Kept reason" } } });
  expect(await screen.findByText(/A re-check has been due since Oct 30, 2026/)).toBeInTheDocument();
  await expectNoAccessibilityProblems();

  await userEvent.click(await screen.findByRole("button", { name: "View version 1" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("Banned")).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

  await userEvent.click(await screen.findByRole("button", { name: "Review again" }));
  expect(await screen.findByDisplayValue("Kept reason")).toBeInTheDocument();
});
