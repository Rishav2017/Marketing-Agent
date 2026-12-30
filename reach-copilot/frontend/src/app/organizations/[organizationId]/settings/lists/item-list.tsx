"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { DropdownMenu, MenuItem, MenuSeparator } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { FormField } from "@/components/ui/form-field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { useAnnounceResults } from "@/lib/announce";
import { api, ApiError } from "@/lib/api/client";
import { describeError } from "@/lib/api/describe-error";
import { useOrganization } from "@/lib/organization";
import { OriginBadge } from "../origin-badge";
import { LoadError, LoadingRows, Pager } from "../parts";
import { AddDialog, EditDialog, RemoveDialog } from "./item-dialogs";
import {
  changedKeys,
  itemPage,
  itemSchema,
  lists,
  shownText,
  type Item,
  type ListName,
} from "./lists";

const PAGE_SIZE = 25;

const states = [
  { value: "all", label: "Active and paused" },
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused" },
] as const;

type State = (typeof states)[number]["value"];

export function ItemList({ list }: { list: ListName }) {
  const { id, can, apiPath } = useOrganization();
  const words = lists[list];
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [state, setState] = useState<State>("all");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<{ dialog: "add" } | { dialog: "edit" | "remove"; item: Item }>();
  const canManage = can("manage_discovery");

  useEffect(() => {
    // Wait for a pause in typing.
    const timer = setTimeout(() => {
      if (typed.trim() === search) return;
      setSearch(typed.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed, search]);

  const items = useQuery({
    queryKey: ["organizations", id, list, { search, state, page }],
    queryFn: ({ signal }) =>
      api.get(apiPath(`/${list}`), itemPage, {
        signal,
        query: {
          search: search || null,
          active: state === "all" ? null : state === "active",
          page,
          page_size: PAGE_SIZE,
        },
      }),
    placeholderData: keepPreviousData,
  });
  useAnnounceResults(items.isPlaceholderData ? undefined : items.data?.total, search);
  const searchProblem =
    items.error instanceof ApiError
      ? items.error.fields.find(({ field }) => field === "search")?.message
      : undefined;
  const filtered = search !== "" || state !== "all";
  const close = () => setOpen(undefined);

  return (
    <Card
      title={words.title}
      description={words.description}
      actions={
        canManage && (
          <Button onClick={() => setOpen({ dialog: "add" })}>Add {words.many}</Button>
        )
      }
    >
      {!canManage && (
        <p className="text-muted">Only an owner or researcher can change this list.</p>
      )}
      <div className="grid gap-3 sm:grid-cols-[1fr_14rem]">
        <FormField label="Search" error={searchProblem}>
          <Input
            type="search"
            maxLength={200}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </FormField>
        <FormField label="Show">
          <Select
            options={states}
            value={state}
            onValueChange={(next) => {
              setState(next);
              setPage(1);
            }}
          />
        </FormField>
      </div>
      {items.isPending ? (
        <LoadingRows label={`Loading ${words.many}`} />
      ) : searchProblem ? null : items.isError ? (
        <LoadError title={`The ${words.many} could not be loaded`} query={items} />
      ) : items.data.items.length === 0 ? (
        <EmptyState
          title={filtered || page > 1 ? "Nothing here" : `No ${words.many} yet`}
          description={
            page > 1
              ? "This page is empty now. Go back to the previous one."
              : filtered
                ? "Try another search, or show active and paused ones."
                : canManage
                  ? `Add ${words.many} such as “${words.example}”.`
                  : `An owner or researcher can add ${words.many}.`
          }
        />
      ) : (
        <ul aria-label={words.title} aria-busy={items.isPlaceholderData} className="flex flex-col">
          {items.data.items.map((item) => (
            <Row
              key={item.id}
              list={list}
              item={item}
              canManage={canManage}
              onEdit={() => setOpen({ dialog: "edit", item })}
              onRemove={() => setOpen({ dialog: "remove", item })}
            />
          ))}
        </ul>
      )}
      {items.data && !items.isError && (
        <Pager
          label={`Pages of ${words.many}`}
          page={page}
          pageSize={PAGE_SIZE}
          total={items.data.total}
          onPageChange={setPage}
        />
      )}
      {open?.dialog === "add" && <AddDialog list={list} onClose={close} />}
      {open?.dialog === "edit" && <EditDialog list={list} item={open.item} onClose={close} />}
      {open?.dialog === "remove" && (
        <RemoveDialog
          list={list}
          item={open.item}
          onClose={close}
          onRemoved={() => {
            if (page > 1 && items.data?.items.length === 1) setPage(page - 1);
          }}
        />
      )}
    </Card>
  );
}

function Row({
  list,
  item,
  canManage,
  onEdit,
  onRemove,
}: {
  list: ListName;
  item: Item;
  canManage: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { id, apiPath } = useOrganization();
  const client = useQueryClient();
  const toast = useToast();
  const text = shownText(list, item.text);
  const pause = useMutation({
    mutationFn: () =>
      api.patch(apiPath(`/${list}/${item.id}`), itemSchema, { active: !item.active }),
    onSuccess: ({ active }) => {
      toast({ tone: "success", title: active ? `Resumed “${text}”` : `Paused “${text}”` });
      return Promise.all(
        changedKeys(id, list).map((queryKey) => client.invalidateQueries({ queryKey })),
      );
    },
    onError: (error) => showFailure(toast, error),
  });

  return (
    <li className="flex items-center justify-between gap-3 border-t border-line py-2.5 first:border-t-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 wrap-anywhere">{text}</span>
        <OriginBadge origin={item.origin} />
        {!item.active && <Badge tone="warning">Paused</Badge>}
      </div>
      {canManage && (
        <DropdownMenu
          align="end"
          trigger={
            <IconButton
              label={`Actions for ${text}`}
              icon={<Ellipsis aria-hidden />}
              disabled={pause.isPending}
              focusableWhenDisabled
            />
          }
        >
          <MenuItem onClick={onEdit}>Edit</MenuItem>
          <MenuItem onClick={() => pause.mutate()}>{item.active ? "Pause" : "Resume"}</MenuItem>
          <MenuSeparator />
          <MenuItem danger onClick={onRemove}>
            Remove
          </MenuItem>
        </DropdownMenu>
      )}
    </li>
  );
}

function showFailure(toast: ReturnType<typeof useToast>, error: Error) {
  toast({
    tone: "error",
    title: "Nothing was changed",
    description: error instanceof ApiError ? describeError(error) : undefined,
  });
}
