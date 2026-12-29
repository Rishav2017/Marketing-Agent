import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { PublishPanel } from "./publish-panel";

const PUBLISHER: Permission[] = ["view_work", "publish_replies"];
const PATH = "/threads/t1/reply/requests/q1";
const THREAD = "https://www.reddit.com/comments/abc1/";
const REPLY = `${THREAD}_/kx1/`;
const AT = "2026-12-20T10:00:00Z";
const COPY = "Copy reply and open thread";

const approved = {
  id: "q1",
  draft_id: "d1",
  revision_number: 2,
  status: "approved" as const,
  submitted_at: AT,
  submitted_by_email: null,
  approved_at: AT,
  approved_by_email: null,
  poster: { name: "Ann", reddit_username: "ann_acme" },
  opened_at: null as string | null,
  published_at: null,
  comment: null,
  end_reason: null,
  closed_at: null,
  closed_by_email: null,
  blocked_by: [] as { code: string; message: string }[],
};
const mine = { is_publisher: true, warnings: [] as object[], published: null as object | null };
const opened = { text: "The approved words.", thread_url: THREAD, warnings: [] };

const openTab = vi.fn();
beforeEach(() => {
  openTab.mockReset();
  vi.stubGlobal("open", openTab);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Answers = Parameters<typeof stubBackend>[0];

function show(answers: Answers = {}, current = approved, permissions = PUBLISHER) {
  // Sets up a clipboard that works.
  const user = userEvent.setup();
  const calls = stubBackend({
    [`GET ${PATH}/publishing`]: () => mine,
    [`POST ${PATH}/open`]: () => opened,
    ...answers,
  });
  const { container } = renderInOrganization(
    <PublishPanel threadId="t1" current={current} />,
    permissions,
  );
  return { user, container, sent: () => calls.filter(({ method }) => method !== "GET") };
}

it("copies the reply, opens the thread and then asks where it was posted", async () => {
  let published: object | null = null;
  const { user, sent, container } = show({
    [`GET ${PATH}/publishing`]: () => ({ ...mine, published }),
    [`POST ${PATH}/publish`]: ({ body }) => {
      if ((body as { url: string }).url === THREAD)
        return refusal(422, "not_a_comment", "This link goes to a thread.");
      published = { url: REPLY };
      return published;
    },
  });
  expect(await screen.findByText(/You post this reply yourself/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "I posted it" })).not.toBeInTheDocument();
  expect(openTab).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: COPY }));
  await waitFor(() => expect(openTab).toHaveBeenCalledTimes(1));
  expect(openTab).toHaveBeenCalledWith(THREAD, "_blank", "noopener,noreferrer");
  expect(await navigator.clipboard.readText()).toBe("The approved words.");
  expect(await screen.findByRole("link", { name: /^Open the thread ?\(opens in a new tab\)$/ })).toHaveAttribute("href", THREAD);

  await user.click(screen.getByRole("button", { name: "I posted it" }));
  const address = screen.getByLabelText("Address of your reply");
  await user.click(screen.getByRole("button", { name: "Mark as published" }));
  expect(await screen.findByText("Paste the address of your reply.")).toBeInTheDocument();
  await user.type(address, THREAD);
  await user.click(screen.getByRole("button", { name: "Mark as published" }));
  expect(await screen.findByText("This link goes to a thread.")).toBeInTheDocument();
  await expectNoAccessibilityProblems(container);

  await user.clear(address);
  await user.type(address, REPLY);
  await user.click(screen.getByRole("button", { name: "Mark as published" }));
  expect(await screen.findByRole("link", { name: /^See the reply on Reddit ?\(opens in a new tab\)$/ })).toHaveAttribute(
    "href",
    REPLY,
  );
  expect(sent().map(({ path }) => path)).toEqual([
    `${PATH}/open`,
    `${PATH}/publish`,
    `${PATH}/publish`,
  ]);
});

it("shows the text to copy by hand when the clipboard is refused", async () => {
  const { user, container } = show();
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("refused"));
  await user.click(await screen.findByRole("button", { name: COPY }));
  expect(await screen.findByLabelText("Approved reply")).toHaveValue("The approved words.");
  expect(screen.getByRole("link", { name: /^Open the thread ?\(opens in a new tab\)$/ })).toHaveAttribute("href", THREAD);
  expect(openTab).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "I posted it" })).toBeInTheDocument();
  await expectNoAccessibilityProblems(container);
});

it("copies and opens nothing when the server refuses", async () => {
  const { user } = show({
    [`POST ${PATH}/open`]: () => refusal(409, "daily_limit", "The daily limit is 3 replies."),
  });
  const write = vi.spyOn(navigator.clipboard, "writeText");
  await user.click(await screen.findByRole("button", { name: COPY }));
  expect(await screen.findByText(/The daily limit is 3 replies/)).toBeInTheDocument();
  expect(openTab).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "I posted it" })).not.toBeInTheDocument();
});

it("shows warnings about the account without stopping the person", async () => {
  const message = "Your account has 12 karma.";
  show({
    [`GET ${PATH}/publishing`]: () => ({ ...mine, warnings: [{ code: "low_karma", message }] }),
  });
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: COPY })).toBeEnabled();
});

it("stops only for a blocker", async () => {
  show({}, { ...approved, blocked_by: [{ code: "daily_limit", message: "Tomorrow." }] });
  expect(await screen.findByRole("button", { name: COPY })).toBeDisabled();
});

it("still asks where the reply is after the page was loaded again", async () => {
  show({}, { ...approved, opened_at: AT });
  expect(await screen.findByRole("button", { name: "I posted it" })).toBeInTheDocument();
  expect(screen.getByText(/Ask a reviewer to send it back/)).toBeInTheDocument();
});

it("offers nothing to anyone but the approved publisher", async () => {
  show({ [`GET ${PATH}/publishing`]: () => ({ ...mine, is_publisher: false }) });
  expect(await screen.findByText("Only Ann can post it.")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("can try again when loading fails", async () => {
  let works = false;
  const { user } = show({
    [`GET ${PATH}/publishing`]: () => (works ? mine : refusal(404, "not_found", "Not found.")),
  });
  const retry = await screen.findByRole("button", { name: /try again/i });
  works = true;
  await user.click(retry);
  expect(await screen.findByRole("button", { name: COPY })).toBeInTheDocument();
});
