import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { KeepFocus } from "./keep-focus";

const place = vi.hoisted(() => ({ pathname: "/a" }));
vi.mock("next/navigation", () => ({ usePathname: () => place.pathname }));

beforeEach(() => {
  place.pathname = "/a";
});

function Page() {
  const [rows, setRows] = useState(["One", "Two"]);
  const [isFull, setIsFull] = useState(false);
  return (
    <>
      <button>Menu</button>
      <main id="content" tabIndex={-1}>
        <h1>Page</h1>
        <section>
          <h2>Rows</h2>
          {rows.map((row) => (
            <button key={row} onClick={() => setRows(rows.filter((other) => other !== row))}>
              Delete {row}
            </button>
          ))}
        </section>
        <nav aria-label="Pages">
          <button disabled={isFull} onClick={() => setIsFull(true)}>
            Next
          </button>
        </nav>
      </main>
      <KeepFocus />
    </>
  );
}

it("goes to the nearest heading when the focused button is deleted", async () => {
  render(<Page />);
  await userEvent.click(screen.getByRole("button", { name: "Delete One" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Rows" })).toHaveFocus());
});

it("stays with the pages when the last one disables its button", async () => {
  render(<Page />);
  await userEvent.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(screen.getByRole("navigation", { name: "Pages" })).toHaveFocus());
});

it("leaves the focus alone while its button is there", async () => {
  render(<Page />);
  await userEvent.click(screen.getByRole("button", { name: "Delete One" }));
  screen.getByRole("button", { name: "Delete Two" }).focus();
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(screen.getByRole("button", { name: "Delete Two" })).toHaveFocus();
});

it("goes to the content when another page opens", () => {
  const { rerender } = render(<Page />);
  screen.getByRole("button", { name: "Menu" }).focus();
  rerender(<Page />);
  expect(screen.getByRole("button", { name: "Menu" })).toHaveFocus();
  place.pathname = "/b";
  rerender(<Page />);
  expect(screen.getByRole("main")).toHaveFocus();
});
