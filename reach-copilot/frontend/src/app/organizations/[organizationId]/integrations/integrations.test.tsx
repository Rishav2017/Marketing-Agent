import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { ORGANIZATION_ID, renderInOrganization } from "@/test/organization";
import { Integrations } from "./integrations";

const services = {
  services: [
    { service: "ai", state: "connected" },
    { service: "google_search", state: "stand_in" },
    { service: "email", state: "not_set_up" },
  ],
  ai_engines: [
    { engine: "chatgpt", state: "stand_in" },
    { engine: "gemini", state: "not_set_up" },
  ],
};
const noTools = { "GET /research-tools": () => ({ items: [], provided: null }) };
const app = {
  enabled: true,
  subreddit: "acmehelp",
  operator: "Acme",
  faqs: 3,
  approved_faqs: 2,
  exported_at: "2026-12-28T10:00:00Z",
  changed_since_export: true,
};

function row(name: string) {
  return within(screen.getByRole("heading", { name }).closest("li")!);
}

it("says how each service runs and what depends on it", async () => {
  stubBackend({
    ...noTools,
    "GET /integrations": () => services,
    "GET /subreddit-app": () => app,
  });
  renderInOrganization(<Integrations />, ["manage_integrations"]);
  expect(await screen.findByRole("heading", { name: "Outside services" })).toBeInTheDocument();

  expect(row("AI").getByText("Connected")).toBeInTheDocument();
  expect(row("AI").queryByText(/The stand-in/)).not.toBeInTheDocument();
  expect(row("Google search").getByText("Offline stand-in")).toBeInTheDocument();
  expect(row("Google search").getByText(/made-up sample threads/)).toBeInTheDocument();
  expect(row("Email").getByText("Not set up")).toBeInTheDocument();
  expect(row("Email").getByText(/nobody can sign up/)).toBeInTheDocument();
  expect(row("ChatGPT").getByText("Offline stand-in")).toBeInTheDocument();
  expect(row("Gemini").getByText("Not set up")).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

  expect(await screen.findByText(/For r\/acmehelp\. 2 of 3 answers approved\./)).toHaveTextContent(
    "have changed since they were last prepared",
  );
  expect(screen.getByRole("link", { name: "Open the subreddit app" })).toHaveAttribute(
    "href",
    `/organizations/${ORGANIZATION_ID}/integrations/subreddit-app`,
  );
  await expectNoAccessibilityProblems();
});

it("keeps one part when the other cannot be loaded, and tries again", async () => {
  const user = userEvent.setup();
  let broken = true;
  stubBackend({
    ...noTools,
    "GET /integrations": () => (broken ? refusal(400, "broken", "It broke") : services),
    "GET /subreddit-app": () => ({
      ...app,
      enabled: false,
      subreddit: null,
      faqs: 0,
    }),
  });
  renderInOrganization(<Integrations />, ["manage_integrations"]);
  expect(await screen.findByText("The services could not be loaded")).toBeInTheDocument();
  expect(await screen.findByText(/No answers yet/)).toBeInTheDocument();
  expect(screen.getByText("Off")).toBeInTheDocument();
  broken = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "Outside services" })).toBeInTheDocument();
});

it("loads nothing for people who may not manage integrations", async () => {
  const calls = stubBackend({});
  renderInOrganization(<Integrations />, ["view_work"]);
  expect(screen.getByText("Only owners and admins can use this page")).toBeInTheDocument();
  await waitFor(() => expect(calls).toEqual([]));
});
