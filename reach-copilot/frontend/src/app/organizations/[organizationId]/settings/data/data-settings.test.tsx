import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/organization";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { DataSettings } from "./data-settings";

const continueAt = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", async (original) => ({ ...(await original()), continueAt }));

const OWNER: Permission[] = ["export_organization", "delete_organization"];
const file = {
  id: "e1",
  created_at: "2026-12-28T10:00:00Z",
  expires_at: "2026-12-31T10:00:00Z",
  size_bytes: 2_345_678,
};

function aRun(changes = {}) {
  return {
    id: "r1",
    kind: "export_organization",
    status: "running",
    step: "collecting",
    done: 5,
    total: 20,
    error: null,
    started_by: null,
    result_id: null,
    created_at: "2026-12-28T10:00:00Z",
    started_at: null,
    finished_at: null,
    ...changes,
  };
}

beforeEach(() => {
  continueAt.mockReset();
  // The run is then followed by asking for it.
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      close() {}
    },
  );
});

it("is closed to everyone but owners", () => {
  renderInOrganization(<DataSettings />, ["manage_settings"]);

  expect(screen.getByText("Your role does not include this")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("makes an export and offers the file when it is done", async () => {
  const user = userEvent.setup();
  let state: object = { export: null, run: null };
  let run = aRun();
  stubBackend({
    "GET /data-export": () => state,
    "POST /data-export": () => {
      state = { export: null, run };
      return Response.json(run, { status: 202 });
    },
    "GET /job-runs/r1": () => run,
  });
  renderInOrganization(<DataSettings />, OWNER);

  await user.click(await screen.findByRole("button", { name: "Export data" }));
  expect(await screen.findByText(/Collecting your data. 25%/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Export data" })).toHaveAttribute("aria-busy", "true");
  await expectNoAccessibilityProblems();

  run = aRun({ status: "succeeded", finished_at: "2026-12-28T10:01:00Z", result_id: "e1" });
  state = { export: file, run };
  const link = await screen.findByRole("link", { name: "Download" }, { timeout: 8000 });
  expect(link).toHaveAttribute(
    "href",
    `/api/v1/organizations/${ORGANIZATION_ID}/data-export/e1/file`,
  );
  expect(screen.getByText(/2.3 MB/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Make a new export" })).toBeEnabled();
  expect(screen.queryByText(/Collecting/)).not.toBeInTheDocument();
}, 15_000);

it("says why an export failed, and why a new one was refused", async () => {
  const user = userEvent.setup();
  const failed = aRun({
    status: "failed",
    error: { code: "interrupted", message: "This stopped before it finished." },
  });
  stubBackend({
    "GET /data-export": () => ({ export: file, run: failed }),
    "POST /data-export": () => refusal(429, "too_many_requests", "Too many attempts."),
  });
  renderInOrganization(<DataSettings />, OWNER);

  expect(await screen.findByText(/This stopped before it finished/)).toBeInTheDocument();
  // The earlier file is still there.
  expect(screen.getByRole("link", { name: "Download" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Make a new export" }));
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
});

it("can try again when the export could not be loaded", async () => {
  const user = userEvent.setup();
  let broken = true;
  stubBackend({
    "GET /data-export": () =>
      broken ? refusal(403, "not_allowed", "No.") : { export: null, run: null },
  });
  renderInOrganization(<DataSettings />, OWNER);

  expect(await screen.findByText("Your export could not be loaded")).toBeInTheDocument();
  broken = false;
  await user.click(screen.getByRole("button", { name: /try again/i }));
  expect(await screen.findByRole("button", { name: "Export data" })).toBeInTheDocument();
});

it("deletes only after the exact name and the password", async () => {
  const user = userEvent.setup();
  let answer: () => Response = () => refusal(403, "wrong_password", "This password is wrong");
  const calls = stubBackend({
    "GET /data-export": () => ({ export: null, run: null }),
    "POST /deletion": () => answer(),
  });
  renderInOrganization(<DataSettings />, OWNER);
  const sent = () => calls.filter(({ path }) => path === "/deletion");

  await user.click(await screen.findByRole("button", { name: "Delete organization" }));
  const confirm = screen.getByRole("button", { name: "Delete for good" });
  const name = screen.getByRole("textbox", { name: "Organization name" });
  await expectNoAccessibilityProblems();

  await user.click(confirm);
  expect(name).toHaveAccessibleDescription(/Type the name exactly/);
  await user.type(name, "acme");
  await user.type(screen.getByLabelText("Your password"), "secret");
  await user.click(confirm);
  expect(sent()).toHaveLength(0);

  await user.clear(name);
  await user.type(name, "Acme");
  await user.click(confirm);
  expect(await screen.findByText("This password is wrong.")).toBeInTheDocument();
  expect(continueAt).not.toHaveBeenCalled();

  answer = () => new Response(null, { status: 204 });
  await user.click(confirm);
  await waitFor(() => expect(continueAt).toHaveBeenCalledWith("/"));
  expect(sent().at(-1)?.body).toEqual({ name: "Acme", password: "secret" });
});
