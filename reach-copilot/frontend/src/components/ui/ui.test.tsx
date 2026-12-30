import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { expectNoAccessibilityProblems } from "@/test/axe";
import { Button } from "./button";
import { Checkbox } from "./checkbox";
import { Dialog, DialogClose } from "./dialog";
import { DropdownMenu, MenuItem } from "./dropdown-menu";
import { ErrorState } from "./error-state";
import { FormField } from "./form-field";
import { IconButton } from "./icon-button";
import { Input } from "./input";
import { PasswordInput } from "./password-input";
import { Select } from "./select";
import { Tabs } from "./tabs";
import { Textarea } from "./textarea";
import { ToastProvider, useToast } from "./toast";
import { Tooltip, TooltipProvider } from "./tooltip";

describe("Button", () => {
  it("works with Enter and Space", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Save</Button>);
    await userEvent.tab();
    await userEvent.keyboard("{Enter} ");
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it("does not submit a form unless asked to", () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole("button")).toHaveAttribute("type", "button");
  });

  it("ignores clicks while loading but keeps focus and its name", async () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Save</Button>);
    await userEvent.tab();
    rerender(
      <Button loading onClick={onClick}>
        Save
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Save" });
    await userEvent.click(button);
    await userEvent.keyboard("{Enter}");
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not submit a form while loading", async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading>
          Save
        </Button>
      </form>,
    );
    await userEvent.click(screen.getByRole("button"));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("is skipped by the keyboard when disabled", async () => {
    render(<Button disabled>Save</Button>);
    await userEvent.tab();
    expect(screen.getByRole("button")).toBeDisabled();
    expect(document.body).toHaveFocus();
  });
});

it("PasswordInput shows and hides the password without submitting", async () => {
  const onSubmit = vi.fn();
  render(
    <form onSubmit={onSubmit}>
      <FormField label="Password">
        <PasswordInput autoComplete="current-password" />
      </FormField>
    </form>,
  );
  const input = screen.getByLabelText("Password");
  await userEvent.type(input, "secret");
  expect(input).toHaveAttribute("type", "password");
  await userEvent.click(screen.getByRole("button", { name: "Show password" }));
  expect(input).toHaveAttribute("type", "text");
  await userEvent.click(screen.getByRole("button", { name: "Hide password" }));
  expect(input).toHaveAttribute("type", "password");
  expect(input).toHaveValue("secret");
  expect(onSubmit).not.toHaveBeenCalled();
  await expectNoAccessibilityProblems();
});

describe("FormField", () => {
  it.each([
    ["Input", <Input key="i" />],
    ["Textarea", <Textarea key="t" />],
    ["Select", <Select key="s" options={[{ value: "a", label: "A" }]} />],
  ])("ties the label, hint and error to %s", async (_, control) => {
    render(
      <FormField label="Website" hint="Your home page." error="Enter an address.">
        {control}
      </FormField>,
    );
    const field = screen.getByLabelText("Website");
    expect(field).toHaveAccessibleDescription(/Your home page\..*Enter an address\./);
    expect(field).toBeInvalid();
    await expectNoAccessibilityProblems();
  });

  it("disables its control", () => {
    render(
      <FormField label="Website" disabled>
        <Input />
      </FormField>,
    );
    expect(screen.getByLabelText("Website")).toBeDisabled();
  });
});

describe("Checkbox", () => {
  it("toggles with Space and by its label", async () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox label="Weekly summary" onCheckedChange={onCheckedChange} />);
    await userEvent.tab();
    await userEvent.keyboard(" ");
    expect(screen.getByRole("checkbox", { name: "Weekly summary" })).toBeChecked();
    await userEvent.click(screen.getByText("Weekly summary"));
    expect(onCheckedChange.mock.calls).toEqual([[true], [false]]);
  });
});

describe("Select", () => {
  it("opens, moves and chooses with the keyboard", async () => {
    const onValueChange = vi.fn();
    render(
      <FormField label="Role">
        <Select
          onValueChange={onValueChange}
          options={[
            { value: "owner", label: "Owner" },
            { value: "viewer", label: "Viewer" },
          ]}
        />
      </FormField>,
    );
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await screen.findByRole("listbox");
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(screen.getByRole("option", { name: "Viewer" })).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("viewer");
    expect(screen.getByRole("combobox", { name: "Role" })).toHaveTextContent("Viewer");
  });
});

describe("Tabs", () => {
  it("moves with arrow keys and shows the chosen panel", async () => {
    render(
      <Tabs
        label="Views"
        tabs={[
          { value: "a", label: "Ranking", content: "Ranking threads" },
          { value: "b", label: "Fresh", content: "Fresh threads" },
        ]}
      />,
    );
    await userEvent.tab();
    await userEvent.keyboard("{ArrowRight}{Enter}");
    expect(screen.getByRole("tab", { name: "Fresh" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Fresh threads");
    await expectNoAccessibilityProblems();
  });
});

describe("Dialog", () => {
  function renderDialog() {
    render(
      <Dialog
        trigger={<Button>Delete</Button>}
        title="Delete this draft?"
        description="It cannot be brought back."
        actions={
          <DialogClose>
            <Button>Keep it</Button>
          </DialogClose>
        }
      />,
    );
  }

  it("holds focus, closes with Escape and returns focus", async () => {
    renderDialog();
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Delete this draft?" });
    expect(dialog).toHaveAccessibleDescription("It cannot be brought back.");
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    await expectNoAccessibilityProblems(dialog);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus());
  });

  it("closes from its own button", async () => {
    renderDialog();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(await screen.findByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});

describe("DropdownMenu", () => {
  it("opens, moves and chooses with the keyboard", async () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(
      <DropdownMenu trigger={<IconButton label="More actions" icon="..." />}>
        <MenuItem onClick={onEdit}>Edit</MenuItem>
        <MenuItem danger onClick={onDelete}>
          Delete
        </MenuItem>
      </DropdownMenu>,
    );
    await userEvent.tab();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus());
    await expectNoAccessibilityProblems(screen.getByRole("menu"));
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onEdit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });
});

describe("Tooltip", () => {
  it("shows on keyboard focus and hides with Escape", async () => {
    render(
      <TooltipProvider>
        <Tooltip content="Copies the text">
          <IconButton label="Copy" icon="+" />
        </Tooltip>
      </TooltipProvider>,
    );
    await userEvent.tab();
    expect(await screen.findByText("Copies the text")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Copies the text")).not.toBeInTheDocument());
  });
});

describe("Toast", () => {
  function Trigger({ tone }: { tone: "success" | "error" }) {
    const toast = useToast();
    return <Button onClick={() => toast({ tone, title: "Result", description: "Details" })}>Go</Button>;
  }

  it("announces an error and can be reached with F6 and dismissed", async () => {
    render(
      <ToastProvider>
        <Trigger tone="error" />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Result");
    await userEvent.keyboard("{F6}");
    expect(screen.getByRole("region", { name: "Notifications" })).toHaveFocus();
    (await screen.findByRole("button", { name: "Dismiss" })).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByText("Details")).not.toBeInTheDocument());
  });

  it("shows other messages in a polite live region", async () => {
    render(
      <ToastProvider>
        <Trigger tone="success" />
      </ToastProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Go" }));
    const region = screen.getByRole("region", { name: "Notifications" });
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(await within(region).findByText("Result")).toBeInTheDocument();
  });
});

describe("ErrorState", () => {
  it("announces the problem, shows the reference and retries", async () => {
    const onRetry = vi.fn();
    render(
      <ErrorState title="Not loaded" description="Try again." requestId="r1" onRetry={onRetry} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Not loaded");
    expect(screen.getByText("Reference: r1")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
