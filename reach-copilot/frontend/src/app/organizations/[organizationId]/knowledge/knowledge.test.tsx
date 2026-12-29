import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { renderInOrganization } from "@/test/organization";
import { Knowledge } from "./knowledge";

const RESEARCHER: Permission[] = ["view_work", "manage_knowledge"];

const guide = {
  id: "s1",
  kind: "file",
  category: "product_docs",
  name: "guide.pdf",
  url: null,
  size_bytes: 2048,
  created_at: "2026-12-20T10:00:00Z",
  status: "ready",
  error: null,
  last_indexed_at: "2026-12-21T10:00:00Z",
  chunk_count: 1,
  needs_reindex: false,
};
const broken = {
  ...guide,
  id: "s2",
  name: "broken.pdf",
  status: "failed",
  error: { code: "corrupted", message: "This file is damaged and cannot be read." },
  last_indexed_at: null,
  chunk_count: 0,
};

type Answer = [status: number, body: unknown];
let answers: Record<string, Answer>;
let sent: { address: string; body: unknown }[];

/** Answers by method and the end of the path, for example "GET /sources". */
beforeEach(() => {
  answers = {};
  sent = [];
  vi.stubGlobal("fetch", async (url: string, { method, body }: RequestInit) => {
    sent.push({ address: `${method} ${url}`, body });
    const address = `${method} ${url.replace(/^.*?(?=\/sources)/, "").split("?")[0]}`;
    const [status, answer] = answers[address] ?? [404, {}];
    return new Response(status === 204 ? null : JSON.stringify(answer), { status });
  });
});
afterEach(() => vi.unstubAllGlobals());

function show(items: unknown[], permissions = RESEARCHER) {
  answers["GET /sources"] = [200, { items, total: items.length }];
  renderInOrganization(<Knowledge />, permissions);
}

function posted() {
  return sent.filter(({ address }) => address.startsWith("POST"));
}

function failure(code: string, message: string, fields?: { field: string; message: string }[]) {
  return { error: { code, message, fields } };
}

it("shows sources with their state, reasons and retry", async () => {
  show([guide, broken, { ...guide, id: "s3", name: "old.pdf", needs_reindex: true }]);
  const row = (await screen.findByRole("heading", { name: "broken.pdf" })).closest("li")!;
  expect(row).toHaveTextContent("This file is damaged and cannot be read.");
  expect(row).toHaveTextContent("Drafts cannot use this source yet.");
  expect(within(row).queryByRole("button", { name: /Preview/ })).not.toBeInTheDocument();
  expect(screen.getByText(/Drafts cannot find this source until it is read again/)).toBeVisible();
  await expectNoAccessibilityProblems();

  const queued = { ...broken, status: "queued", error: null };
  answers["POST /sources/s2/reindex"] = [202, queued];
  answers["GET /sources"] = [200, { items: [queued], total: 1 }];
  await userEvent.click(within(row).getByRole("button", { name: "Try again: broken.pdf" }));
  expect(await screen.findByText("Waiting to be read")).toBeInTheDocument();
});

it("filters on the server", async () => {
  show([guide]);
  await userEvent.type(await screen.findByLabelText("Search by name or address"), "gui");
  await waitFor(() => expect(sent.at(-1)?.address).toContain("search=gui&page=1"));
  await userEvent.click(screen.getByRole("combobox", { name: "Status" }));
  answers["GET /sources"] = [200, { items: [], total: 0 }];
  await userEvent.click(await screen.findByRole("option", { name: "Failed" }));
  expect(await screen.findByText("No source matches")).toBeInTheDocument();
  expect(sent.at(-1)?.address).toContain("status=failed");
});

it("adds website pages and names the address that was refused", async () => {
  show([]);
  expect(await screen.findByText("No sources yet")).toBeInTheDocument();
  answers["POST /sources/web-pages"] = [
    422,
    failure("validation_error", "Not valid", [{ field: "urls.1", message: "Not a web address" }]),
  ];
  await userEvent.type(screen.getByLabelText("Page addresses"), "acme.com{Enter}nonsense");
  await userEvent.click(screen.getByRole("button", { name: "Add pages" }));
  expect(await screen.findByText("nonsense: Not a web address.")).toBeInTheDocument();

  answers["POST /sources/web-pages"] = [201, { added: [guide], already_present: 1 }];
  await userEvent.click(screen.getByRole("button", { name: "Add pages" }));
  expect(await screen.findByText("1 page added")).toBeInTheDocument();
  expect(posted().at(-1)?.body).toBe(JSON.stringify({ urls: ["acme.com", "nonsense"] }));
});

it("uploads each file and explains the ones that cannot be used", async () => {
  show([]);
  await userEvent.click(await screen.findByRole("tab", { name: "Files" }));
  const good = new File(["text"], "guide.pdf");
  const large = new File(["x"], "large.pdf");
  Object.defineProperty(large, "size", { value: 21 * 1024 * 1024 });
  answers["POST /sources/files"] = [
    409,
    failure("already_exists", "This is already in your knowledge base."),
  ];
  const files = [good, large, new File([], "empty.txt"), new File(["x"], "photo.png")];
  await userEvent.upload(screen.getByLabelText("Choose files"), files, { applyAccept: false });
  await userEvent.click(screen.getByRole("button", { name: "Upload" }));

  expect(await screen.findByText(/^photo.png: Upload a PDF, Word/)).toBeInTheDocument();
  expect(screen.getByText(/^guide.pdf: This is already in/)).toBeInTheDocument();
  expect(screen.getByText(/^large.pdf: This file is larger than 20 MB/)).toBeInTheDocument();
  expect(screen.getByText("empty.txt: This file is empty.")).toBeInTheDocument();
  expect(posted()).toHaveLength(1);
  expect(posted()[0]?.address).toContain("file_name=guide.pdf&category=product_docs");
  expect(posted()[0]?.body).toBe(good);
});

it("adds pasted text", async () => {
  show([]);
  await userEvent.click(await screen.findByRole("tab", { name: "Pasted text" }));
  await userEvent.click(screen.getByRole("button", { name: "Add text" }));
  expect(screen.getByText("Give the text a name.")).toBeInTheDocument();
  expect(posted()).toEqual([]);

  answers["POST /sources/text"] = [201, guide];
  await userEvent.type(screen.getByLabelText("Name"), "Refunds");
  await userEvent.type(screen.getByLabelText("Text"), "Five days");
  await userEvent.click(screen.getByRole("button", { name: "Add text" }));
  expect(await screen.findByText("Text added")).toBeInTheDocument();
  expect(JSON.parse(String(posted()[0]?.body))).toEqual({
    name: "Refunds",
    text: "Five days",
    category: "internal",
  });
});

it("previews what was read as plain text, and removes a source after asking", async () => {
  answers["GET /sources/s1/passages"] = [
    200,
    { items: [{ heading: "Help", page: 3, text: "<img src=x> Refunds" }], total: 1 },
  ];
  show([guide]);
  await userEvent.click(await screen.findByRole("button", { name: "Preview: guide.pdf" }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("<img src=x> Refunds")).toBeInTheDocument();
  expect(within(dialog).getByText("Help · Page 3")).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

  await userEvent.click(await screen.findByRole("button", { name: "Remove: guide.pdf" }));
  answers["DELETE /sources/s1"] = [204, null];
  answers["GET /sources"] = [200, { items: [], total: 0 }];
  await userEvent.click(await screen.findByRole("button", { name: "Remove source" }));
  expect(await screen.findByText("Source removed")).toBeInTheDocument();
  expect(await screen.findByText("No sources yet")).toBeInTheDocument();
});

it("shows what the AI would find, or that nothing fits", async () => {
  show([guide], ["view_work"]);
  expect(await screen.findByText(/Only an Owner or a Researcher can change/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();

  const passage = { source_id: "s1", source_name: "guide.pdf", url: null, heading: null, page: 1 };
  answers["POST /sources/search"] = [200, { passages: [{ ...passage, text: "Five days." }] }];
  await userEvent.type(screen.getByLabelText("Question"), "Refunds?{Enter}");
  const results = await screen.findByRole("region", { name: "Results" });
  expect(results).toHaveTextContent("Five days.");

  answers["POST /sources/search"] = [200, { passages: [] }];
  await userEvent.type(screen.getByLabelText("Question"), " Now?{Enter}");
  expect(await screen.findByText(/Nothing was found for "Refunds\? Now\?"/)).toBeInTheDocument();
});

it("recovers from a failed load, and shows nothing to an Analyst", async () => {
  answers["GET /sources"] = [403, failure("forbidden", "No access")];
  renderInOrganization(<Knowledge />, RESEARCHER);
  const retry = await screen.findByRole("button", { name: "Try again" });
  answers["GET /sources"] = [200, { items: [guide], total: 1 }];
  await userEvent.click(retry);
  expect(await screen.findByRole("heading", { name: "guide.pdf" })).toBeInTheDocument();

  sent = [];
  renderInOrganization(<Knowledge />, []);
  expect(screen.getByText("Your role cannot see the knowledge base")).toBeInTheDocument();
  expect(sent).toEqual([]);
});
