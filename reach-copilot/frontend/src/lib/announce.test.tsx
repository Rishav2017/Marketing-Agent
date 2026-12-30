import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { Announcer, useAnnounceChange, useAnnounceResults } from "./announce";
import { usePageTitle } from "./page-title";

function State({ message }: { message: string | null }) {
  useAnnounceChange(message);
  return <Announcer />;
}

function Results({ total, search }: { total?: number; search: string }) {
  useAnnounceResults(total, search);
  return <Announcer />;
}

const said = () => document.querySelector("[aria-live=polite]")?.textContent;

it("announces changes, but not what was there when the page opened", () => {
  const { rerender } = render(<State message={null} />);
  rerender(<State message="Reading" />);
  expect(said()).toBe("");
  rerender(<State message={null} />);
  rerender(<State message="Ready" />);
  expect(said()).toBe("Ready");
});

it("says how many results a search has once they are there", () => {
  const { rerender } = render(<Results total={7} search="" />);
  rerender(<Results search="inbox" />);
  expect(said()).toBe("");
  rerender(<Results total={1} search="inbox" />);
  expect(said()).toBe("1 result for inbox");
});

function Titled({ title }: { title: string }) {
  usePageTitle(title);
  return null;
}

it("names the tab after the content, and puts the page's title back", () => {
  document.title = "Opportunity | Reach Copilot";
  const { unmount } = render(<Titled title="Best shared inbox?" />);
  expect(document.title).toBe("Best shared inbox? | Reach Copilot");
  unmount();
  expect(document.title).toBe("Opportunity | Reach Copilot");
});
