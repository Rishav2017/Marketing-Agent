"use client";

import { Copy, Ellipsis, Inbox, Pencil, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogClose } from "@/components/ui/dialog";
import { DropdownMenu, MenuItem, MenuSeparator } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { PasswordInput } from "@/components/ui/password-input";
import { Select } from "@/components/ui/select";
import { Loading, Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { useToast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { ExampleForm } from "./example-form";

const colors = [
  ["Canvas", "bg-canvas"],
  ["Surface", "bg-surface"],
  ["Hover", "bg-hover"],
  ["Pressed", "bg-pressed"],
  ["Control", "bg-control"],
  ["Muted", "bg-muted"],
  ["Ink", "bg-ink"],
  ["Accent", "bg-accent"],
  ["Accent soft", "bg-accent-soft"],
  ["Success", "bg-success-ink"],
  ["Warning", "bg-warning-ink"],
  ["Danger", "bg-danger"],
] as const;

const roles = [
  { value: "owner", label: "Owner" },
  { value: "reviewer", label: "Reviewer" },
  { value: "viewer", label: "Viewer" },
  { value: "billing", label: "Billing (not available)", disabled: true },
] as const;

const threads = [
  { title: "Best way to track mentions of a small brand?", place: "r/smallbusiness", rank: 3 },
  { title: "Tools for finding customer questions", place: "r/startups", rank: 7 },
];

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3">{children}</div>;
}

export function Gallery() {
  const toast = useToast();
  const [saving, setSaving] = useState(false);

  function save() {
    setSaving(true);
    setTimeout(() => {
      setSaving(false);
      toast({ tone: "success", title: "Saved" });
    }, 1500);
  }

  return (
    <main className="mx-auto flex max-w-page flex-col gap-6 px-4 py-8 sm:px-8">
      <header className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-title font-semibold">Components</h1>
          <p className="max-w-prose text-muted">
            Every shared component and its states, with sample text. This page exists only on the
            development server.
          </p>
        </div>
        <ThemeToggle />
      </header>

      <div className="grid gap-6 *:min-w-0 lg:grid-cols-2">
        <Card title="Color" className="lg:col-span-2">
          <ul className="grid grid-cols-3 gap-4 sm:grid-cols-6">
            {colors.map(([name, background]) => (
              <li key={name} className="flex flex-col gap-1.5 text-small text-muted">
                <span className={`h-10 rounded-control border border-line ${background}`} />
                {name}
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Type">
          <div className="flex flex-col gap-2">
            <p className="text-title font-semibold">Title, for the page</p>
            <p className="text-heading font-semibold">Heading, for a section</p>
            <p className="text-lead">Lead, for an opening line</p>
            <p>Body, for almost everything. Names keep their letters: Łukasz, Şebnem, Dvořák.</p>
            <p className="text-small text-muted">Small, for hints</p>
            <p className="text-caption text-muted">Caption, for labels in tight places</p>
          </div>
        </Card>

        <Card title="Buttons">
          <Row>
            <Button loading={saving} onClick={save}>
              {saving ? "Saving" : "Save"}
            </Button>
            <Button variant="secondary" onClick={() => toast({ title: "Secondary pressed" })}>
              Secondary
            </Button>
            <Button variant="ghost" onClick={() => toast({ title: "Ghost pressed" })}>
              Ghost
            </Button>
            <Button variant="danger" onClick={() => toast({ title: "Danger pressed" })}>
              Danger
            </Button>
          </Row>
          <Row>
            <Button disabled>Disabled</Button>
            <Button variant="secondary" disabled>
              Disabled
            </Button>
            <Button loading>Loading</Button>
            <Button variant="secondary" loading>
              Loading
            </Button>
          </Row>
          <Row>
            <Button size="sm">Small</Button>
            <Button>Medium</Button>
            <Button size="lg">Large</Button>
          </Row>
        </Card>

        <Card title="Form" description="Checked with Zod when you submit it.">
          <ExampleForm />
        </Card>

        <Card title="Field states">
          <FormField label="Website" error="Enter a full address, such as https://example.com.">
            <Input defaultValue="example" />
          </FormField>
          <FormField label="Password">
            <PasswordInput autoComplete="new-password" defaultValue="example" />
          </FormField>
          <FormField label="Workspace" hint="Only an owner can change this." disabled>
            <Input defaultValue="Example Company" />
          </FormField>
          <FormField label="Role" hint="Decides what this person can do.">
            <Select options={roles} defaultValue="reviewer" />
          </FormField>
          <FormField label="Role" disabled>
            <Select options={roles} />
          </FormField>
          <FormField label="Notes" optional>
            <Textarea placeholder="Anything a teammate should know" />
          </FormField>
          <Checkbox label="Weekly summary" hint="Sent on Monday morning." defaultChecked />
          <Checkbox label="All subreddits" indeterminate />
          <Checkbox label="Not available on this plan" disabled />
        </Card>

        <Card title="Table" className="lg:col-span-2">
          <Table label="Example threads">
            <TableHead>
              <TableRow>
                <TableHeader>Thread</TableHeader>
                <TableHeader>Subreddit</TableHeader>
                <TableHeader className="text-right">Google position</TableHeader>
                <TableHeader>Status</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {threads.map((thread) => (
                <TableRow key={thread.title}>
                  <TableCell className="min-w-64 font-medium">{thread.title}</TableCell>
                  <TableCell className="text-muted">{thread.place}</TableCell>
                  <TableCell className="text-right">{thread.rank}</TableCell>
                  <TableCell>
                    <Badge tone="accent">New</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>

        <Card title="Badges">
          <Row>
            <Badge>Draft</Badge>
            <Badge tone="accent">New</Badge>
            <Badge tone="success">Published</Badge>
            <Badge tone="warning">Needs review</Badge>
            <Badge tone="danger">Removed</Badge>
          </Row>
        </Card>

        <Card title="Tabs">
          <Tabs
            label="Example views"
            tabs={[
              { value: "ranking", label: "Ranking", content: "Threads on the first page of Google." },
              { value: "fresh", label: "Fresh", content: "Threads from the last week." },
              { value: "archive", label: "Archive", content: null, disabled: true },
            ]}
          />
        </Card>

        <Card title="Dialog, menu and tooltip">
          <Row>
            <Dialog
              trigger={<Button variant="secondary">Delete draft</Button>}
              title="Delete this draft?"
              description="The thread stays in your list. The draft cannot be brought back."
              actions={
                <>
                  <DialogClose>
                    <Button variant="secondary">Keep it</Button>
                  </DialogClose>
                  <DialogClose>
                    <Button variant="danger" onClick={() => toast({ title: "Draft deleted" })}>
                      Delete draft
                    </Button>
                  </DialogClose>
                </>
              }
            />
            <DropdownMenu
              trigger={<IconButton label="More actions" icon={<Ellipsis aria-hidden />} />}
            >
              <MenuItem icon={<Pencil aria-hidden />} onClick={() => toast({ title: "Edit chosen" })}>
                Edit
              </MenuItem>
              <MenuItem icon={<Copy aria-hidden />} disabled onClick={() => undefined}>
                Copy
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                danger
                icon={<Trash2 aria-hidden />}
                onClick={() => toast({ title: "Delete chosen" })}
              >
                Delete
              </MenuItem>
            </DropdownMenu>
            <Tooltip content="Copy the reply">
              <IconButton
                label="Copy the reply"
                icon={<Copy aria-hidden />}
                onClick={() => toast({ tone: "success", title: "Copied" })}
              />
            </Tooltip>
          </Row>
        </Card>

        <Card title="Toasts">
          <Row>
            <Button
              variant="secondary"
              onClick={() => toast({ title: "Scan started", description: "This takes a minute." })}
            >
              Neutral
            </Button>
            <Button
              variant="secondary"
              onClick={() => toast({ tone: "success", title: "Reply approved" })}
            >
              Success
            </Button>
            <Button
              variant="secondary"
              onClick={() =>
                toast({
                  tone: "error",
                  title: "Reply not saved",
                  description: "Check your connection and try again.",
                })
              }
            >
              Error
            </Button>
          </Row>
        </Card>

        <Card title="Notices">
          <Notice tone="success">Your password was changed.</Notice>
          <Notice tone="danger">Too many attempts. Try again in a minute.</Notice>
        </Card>

        <Card title="Loading">
          <Loading label="Loading threads">
            <div className="flex flex-col gap-3">
              <Skeleton className="h-5 w-3/5" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          </Loading>
        </Card>

        <Card title="Empty">
          <EmptyState
            icon={<Inbox aria-hidden />}
            title="No threads yet"
            description="Add a keyword and the next scan will look for matching conversations."
            action={
              <Button onClick={() => toast({ title: "Add a keyword pressed" })}>Add a keyword</Button>
            }
          />
        </Card>

        <Card title="Error">
          <ErrorState
            title="Threads could not be loaded"
            description="The server did not answer. Your data is safe."
            requestId="req_example"
            onRetry={() => toast({ title: "Try again pressed" })}
          />
        </Card>
      </div>
    </main>
  );
}
