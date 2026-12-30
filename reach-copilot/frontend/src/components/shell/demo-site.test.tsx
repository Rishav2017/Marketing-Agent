import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Home } from "@/app/home";
import { createQueryClient } from "@/lib/api/query-client";
import { ShellFrame } from "./shell-frame";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({ replace: vi.fn() }),
}));

beforeEach(() => {
  const signedOut = {
    error: { code: "not_signed_in", message: "Sign in first." },
  };
  vi.stubGlobal("fetch", async () => Response.json(signedOut, { status: 401 }));
});
afterEach(() => vi.unstubAllEnvs());

function show() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ShellFrame topBar={null}>
        <Home />
      </ShellFrame>
    </QueryClientProvider>,
  );
}

it("shows the product without anything of the demo", async () => {
  show();
  expect(await screen.findByRole("link", { name: "Create an account" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Sign in" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Open the demo" })).toBeNull();
  expect(screen.queryByText("View as:")).toBeNull();
});

it("offers the demo instead of an account when it is built as the demo", async () => {
  vi.stubEnv("NEXT_PUBLIC_DEMO_SITE", "1");
  show();
  expect(await screen.findByRole("button", { name: "Open the demo" })).toBeVisible();
  expect(screen.getByText("View as:")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Create an account" })).toBeNull();
});
