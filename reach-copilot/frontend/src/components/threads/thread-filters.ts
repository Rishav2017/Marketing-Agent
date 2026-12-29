import type { ThreadQuery } from "./thread-api";
import { INTENT_LEVELS, INTENT_TYPES } from "./wording";

export interface FilterOption {
  value: string;
  label: string;
  /** What to ask the backend for. */
  query: ThreadQuery;
}

/** One choice above a list. Its name is also the one in the address bar. */
export interface Filter {
  name: string;
  label: string;
  /** The first is used when the address names none. */
  options: readonly FilterOption[];
}

export function chosenOption({ options }: Filter, asked: string | null | undefined) {
  return options.find(({ value }) => value === asked) ?? options[0];
}

const any = (label: string): FilterOption => ({ value: "any", label, query: {} });

function postedWithin(days: number, label: string): FilterOption {
  return { value: `${days}d`, label, query: { posted_within_days: days } };
}

export const worthAnswering: Filter = {
  name: "show",
  label: "Show",
  options: [
    { value: "worth", label: "Worth answering", query: { is_opportunity: true } },
    { value: "all", label: "All threads", query: {} },
  ],
};

export const status: Filter = {
  name: "status",
  label: "Status",
  options: [
    { value: "open", label: "Not dismissed", query: { status: ["new", "saved"] } },
    { value: "saved", label: "Saved", query: { status: ["saved"] } },
    { value: "dismissed", label: "Dismissed", query: { status: ["dismissed"] } },
  ],
};

export const intent: Filter = {
  name: "intent",
  label: "Intent level",
  options: [
    any("Any level"),
    ...Object.entries(INTENT_LEVELS).map(([value, label]) => ({
      value,
      label,
      query: { intent_level: [value] },
    })),
  ],
};

export const intentType: Filter = {
  name: "type",
  label: "Intent type",
  options: [
    any("Any type"),
    ...Object.entries(INTENT_TYPES).map(([value, label]) => ({
      value,
      label,
      query: { intent_type: [value] },
    })),
  ],
};

export const feed: Filter = {
  name: "feed",
  label: "Found by",
  options: [
    any("Any way"),
    { value: "ranking", label: "Ranking on Google", query: { feed: "ranking" } },
    { value: "fresh", label: "Recent posts", query: { feed: "fresh" } },
    { value: "added", label: "Added by link", query: { feed: "added" } },
  ],
};

export const posted: Filter = {
  name: "posted",
  label: "Posted",
  options: [
    any("Any time"),
    postedWithin(1, "Past day"),
    postedWithin(7, "Past week"),
    postedWithin(30, "Past month"),
    postedWithin(365, "Past year"),
  ],
};

/** Without the date it was posted, a thread is only listed under "Any time". */
export const freshness: Filter = {
  name: "posted",
  label: "Posted",
  options: [postedWithin(7, "Past week"), postedWithin(1, "Past day"), any("Any time")],
};

export const topTen: Filter = {
  name: "new",
  label: "Top 10",
  options: [
    any("All threads"),
    { value: "7d", label: "New in the past week", query: { entered_top_ten_within_days: 7 } },
    { value: "30d", label: "New in the past month", query: { entered_top_ten_within_days: 30 } },
  ],
};

export function assignedTo(userId: string): Filter {
  return {
    name: "assigned",
    label: "Assigned to",
    options: [any("Anyone or nobody"), { value: "me", label: "Me", query: { assigned_to: userId } }],
  };
}

const SORTS = {
  score: "Highest score",
  position: "Best Google position",
  posted: "Newest post",
  found: "Found most recently",
};

/** Takes the sort orders of one list, its usual one first. */
export function sortBy(...names: (keyof typeof SORTS)[]): Filter {
  return {
    name: "sort",
    label: "Sort by",
    options: names.map((value) => ({ value, label: SORTS[value], query: { sort: value } })),
  };
}
