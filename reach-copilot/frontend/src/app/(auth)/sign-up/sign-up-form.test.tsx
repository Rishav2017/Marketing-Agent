import { QueryClientProvider } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { createQueryClient } from "@/lib/api/query-client";
import { rememberedInvitation } from "@/lib/auth/invitation";
import { SignUpForm } from "./sign-up-form";

const signUps: unknown[] = [];

beforeEach(() => {
  signUps.length = 0;
  sessionStorage.setItem("reach-invitation", "secret-token");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/auth/me")) {
      const error = { code: "sign_in_required", message: "Sign in first" };
      return Response.json({ error }, { status: 401 });
    }
    signUps.push(JSON.parse(String(init?.body)));
    return Response.json({ message: "Check your email" });
  });
});

/** As in a browser: the server's page has the organization, as it cannot see the invitation. */
async function open() {
  const page = (
    <QueryClientProvider client={createQueryClient()}>
      <SignUpForm />
    </QueryClientProvider>
  );
  document.body.innerHTML = `<div>${renderToString(page)}</div>`;
  expect(screen.getByLabelText("Organization")).toBeInTheDocument();
  await act(async () => void hydrateRoot(document.body.firstElementChild!, page));
}

async function createAccount() {
  await userEvent.type(screen.getByLabelText("Work email"), "ann@example.com");
  await userEvent.type(screen.getByLabelText("Password"), "correct horse battery");
  await userEvent.click(screen.getByRole("button", { name: "Create account" }));
  await screen.findByRole("heading", { name: "Check your email" });
}

const account = { email: "ann@example.com", password: "correct horse battery" };

it("asks an invited person for no organization", async () => {
  await open();
  expect(screen.queryByLabelText("Organization")).not.toBeInTheDocument();
  await createAccount();
  expect(signUps).toEqual([account]);
});

it("lets an invited person start their own organization instead", async () => {
  await open();
  await userEvent.click(screen.getByRole("button", { name: "Start my own organization instead" }));
  expect(rememberedInvitation()).toBeNull();
  await userEvent.type(screen.getByLabelText("Organization"), "Acme");
  await createAccount();
  expect(signUps).toEqual([{ ...account, organization_name: "Acme" }]);
});
