import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { refusal, stubBackend } from "@/test/backend";
import { renderInOrganization } from "@/test/organization";
import { ProductProfile } from "./product-profile";

function product(version: number, companyName: string) {
  return {
    version,
    updated_at: "2026-12-28T10:00:00Z",
    facts: {
      company_name: { text: companyName, origin: "website" },
      product_name: null,
      category: null,
      description: null,
      value_proposition: null,
      core_features: [
        { text: "Sends invoices", origin: "ai_suggestion" },
        { text: "Tracks time", origin: "user" },
      ],
      target_audience: [],
      customer_problems: [],
      use_cases: [],
      differentiators: [],
      public_pricing: [],
    },
  };
}

it("shows the facts, where they came from, and no way to edit without permission", async () => {
  stubBackend({ "GET /product": () => product(1, "Acme Ltd") });
  renderInOrganization(<ProductProfile />, ["view_work"]);

  expect(await screen.findByText("Acme Ltd")).toBeInTheDocument();
  expect(screen.getByText("Found on your website")).toBeInTheDocument();
  expect(screen.getByText("AI suggestion")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
  await expectNoAccessibilityProblems();
});

it("saves changes against the version that was opened", async () => {
  const user = userEvent.setup();
  const calls = stubBackend({
    "GET /product": () => product(3, "Acme Ltd"),
    "PATCH /product": () => product(4, "New Ltd"),
  });
  renderInOrganization(<ProductProfile />, ["view_work", "manage_settings"]);
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  const name = screen.getByRole("textbox", { name: "Company name" });
  expect(name).toHaveFocus();
  await user.clear(name);
  await user.type(name, "New Ltd");
  await user.type(screen.getByRole("textbox", { name: "Main features" }), "\n\n Exports files ");
  await user.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByText("New Ltd")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
  expect(calls.at(-1)?.body).toMatchObject({
    version: 3,
    company_name: "New Ltd",
    description: "",
    core_features: ["Sends invoices", "Tracks time", "Exports files"],
  });
}, 20_000);

it("explains refused lines, and an edit someone else overtook", async () => {
  const user = userEvent.setup();
  let current = product(1, "Acme Ltd");
  let answer = refusal(422, "validation_error", "Not valid.", [
    { field: "core_features.1", message: "Use at most 500 characters." },
  ]);
  stubBackend({ "GET /product": () => current, "PATCH /product": () => answer });
  renderInOrganization(<ProductProfile />, ["view_work", "manage_discovery"]);
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Line 2: Use at most 500 characters.")).toBeInTheDocument();

  answer = refusal(409, "profile_changed", "Someone else changed the product profile.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  current = product(2, "Their Ltd");
  await user.click(await screen.findByRole("button", { name: /load the latest/ }));
  expect(await screen.findByDisplayValue("Their Ltd")).toBeInTheDocument();
});

it("recovers when loading fails", async () => {
  const user = userEvent.setup();
  let fails = true;
  stubBackend({
    "GET /product": () => (fails ? refusal(409, "odd", "Not now") : product(1, "Acme Ltd")),
  });
  renderInOrganization(<ProductProfile />, ["view_work"]);
  expect(await screen.findByText("Not now.")).toBeInTheDocument();
  fails = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Acme Ltd")).toBeInTheDocument();
});

it("tells an analyst that this is not for them", () => {
  renderInOrganization(<ProductProfile />, ["view_analytics"]);
  expect(screen.getByText("Your role does not include this")).toBeInTheDocument();
});
