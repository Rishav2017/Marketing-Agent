import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import { beforeEach, expect, it } from "vitest";
import { Providers } from "@/app/providers";
import { expectNoAccessibilityProblems } from "@/test/axe";
import nextConfig from "../../../next.config";
import { Gallery } from "./gallery";

beforeEach(() => {
  localStorage.clear();
  render(<Gallery />, { wrapper: Providers });
});

it("has no accessibility problems", async () => {
  await expectNoAccessibilityProblems();
});

it("shows form errors, focuses the first one and accepts a corrected form", async () => {
  await userEvent.click(screen.getByRole("button", { name: "Check the form" }));
  const name = screen.getByLabelText("Name");
  await waitFor(() => expect(name).toHaveAccessibleDescription("Enter your name."));
  expect(name).toHaveFocus();
  expect(screen.getByText("Choose your role.")).toBeInTheDocument();
  expect(screen.getByText("Tick this to continue.")).toBeInTheDocument();

  await userEvent.type(name, "Asha");
  await userEvent.click(screen.getAllByRole("combobox", { name: "Role" })[0]);
  await userEvent.click(await screen.findByRole("option", { name: "Founder" }));
  await userEvent.type(screen.getByLabelText("Disclosure line"), "I work for Example.");
  await userEvent.click(screen.getByRole("checkbox", { name: "I will post every reply myself" }));
  await userEvent.click(screen.getByRole("button", { name: "Check the form" }));
  expect(await screen.findByText("Hello, Asha.")).toBeInTheDocument();
});

it("switches the theme and remembers it", async () => {
  expect(document.documentElement).toHaveAttribute("data-theme", "light");
  await userEvent.click(screen.getByRole("button", { name: "Use dark theme" }));
  expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  expect(localStorage.getItem("reach-theme")).toBe("dark");
  expect(screen.getByRole("button", { name: "Use light theme" })).toBeInTheDocument();
});

it("exists only on the development server", () => {
  expect(nextConfig(PHASE_DEVELOPMENT_SERVER).pageExtensions).toContain("dev.tsx");
  expect(nextConfig(PHASE_PRODUCTION_BUILD).pageExtensions).not.toContain("dev.tsx");
});
