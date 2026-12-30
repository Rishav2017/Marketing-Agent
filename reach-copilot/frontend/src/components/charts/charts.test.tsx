import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { BarTable } from "./bar-table";
import { LineChart, wholeTicks } from "./line-chart";

const percent = (value: number) => `${value * 100}%`;

function Chart() {
  return (
    <LineChart
      label="Mention rate"
      pointName="Week"
      points={["One", "Two", "Three", "Four"].map((label) => ({ key: label, label, shortLabel: label }))}
      series={[
        { key: "a", name: "Alpha", slot: 1, values: [0.5, null, 0, 1], notes: ["1 of 2", null, "0 of 2", "2 of 2"] },
        { key: "b", name: "Beta", slot: 2, values: [0.25, 0.5, 0.75, null] },
      ]}
      format={percent}
      ticks={[0, 0.5, 1]}
    />
  );
}

it("reads out the latest point first, and others by keyboard", async () => {
  render(<Chart />);
  const slider = screen.getByRole("slider", { name: "Mention rate: Week" });
  expect(slider).toHaveAttribute("aria-valuetext", "Four; Alpha 100%, 2 of 2; Beta No data");

  await userEvent.tab();
  expect(slider).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}{ArrowLeft}");
  expect(slider).toHaveAttribute("aria-valuetext", "Three; Alpha 0%, 0 of 2; Beta 75%");
  await userEvent.keyboard("{Home}");
  expect(slider).toHaveAttribute("aria-valuenow", "1");
  fireEvent.pointerLeave(slider, { pointerType: "mouse" });
});

it("leaves a gap where there is no number, and gives the same numbers in a table", async () => {
  const { container } = render(<Chart />);
  const lines = [...container.querySelectorAll("polyline")].map(
    (line) => line.getAttribute("points")!.split(" ").length,
  );
  expect(lines).toEqual([1, 2, 3]);

  await userEvent.click(screen.getByText("Show these numbers as a table"));
  const row = within(screen.getByRole("table", { name: "Mention rate" })).getByRole("row", { name: /^Two/ });
  expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["No data", "50%"]);
  await expectNoAccessibilityProblems();
});

it("shows bars as a table", async () => {
  render(
    <BarTable
      label="Rates"
      nameHeader="Name"
      valueHeader="Rate"
      bars={[
        { key: "you", name: "You", value: 0.5, note: "1 of 2 answers", highlight: true },
        { key: "rival", name: "Rival", value: 0 },
      ]}
      format={percent}
      max={1}
    />,
  );
  expect(screen.getByRole("row", { name: /You.*50%.*1 of 2 answers/ })).toBeInTheDocument();
  expect(screen.getByRole("row", { name: /Rival.*0%/ }).querySelector("rect")).toBeNull();
  await expectNoAccessibilityProblems();
});

it.each([
  [0, [0, 1]],
  [3, [0, 1, 2, 3]],
  [9, [0, 5, 10]],
  [70, [0, 20, 40, 60, 80]],
])("chooses whole marks up to %i", (max, marks) => {
  expect(wholeTicks(max)).toEqual(marks);
});

it("makes room below 0", () => {
  const { container } = render(
    <LineChart
      label="Votes"
      pointName="Day"
      points={["One", "Two"].map((label) => ({ key: label, label, shortLabel: label }))}
      series={[{ key: "votes", name: "Votes", slot: 1, values: [-3, 4] }]}
      format={String}
    />,
  );
  const marks = [...container.querySelectorAll("text.tabular-nums")].map((mark) => mark.textContent);
  expect(marks).toEqual(["-3", "-2", "-1", "0", "1", "2", "3", "4"]);
  const [low, high] = container.querySelector("polyline")!.getAttribute("points")!.split(" ");
  expect(Number(low.split(",")[1])).toBeGreaterThan(Number(high.split(",")[1]));
});
