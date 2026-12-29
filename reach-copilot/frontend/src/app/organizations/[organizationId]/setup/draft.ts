import type { FieldProblem } from "@/lib/api/client";
import type { Fact, Saved, Suggestion } from "./data";
import {
  DISCOVERY_LISTS,
  FACT_LISTS,
  SINGLE_FACTS,
  type FieldName,
  type ListName,
} from "./fields";

export interface Source extends Fact {
  saved: boolean;
}

export interface DraftItem {
  id: string;
  text: string;
  /** Where the text may have come from. Once it differs from all of them, it is the person's. */
  sources: Source[];
}

/** Every field is a list. The single facts always have exactly one item, perhaps empty. */
export interface Draft {
  website: string;
  items: Record<FieldName, DraftItem[]>;
}

let lastId = 0;
export function newItem(text = "", sources: Source[] = []): DraftItem {
  return { id: `item-${++lastId}`, text, sources };
}

/** The backend compares texts the same way. */
const keyOf = (text: string) => text.trim().split(/\s+/).join(" ").toLowerCase();

export function sourceOf({ text, sources }: DraftItem) {
  return sources.find((source) => source.text === text.trim());
}

/** Saved values win. What the website suggests instead is offered beside or after them. */
export function makeDraft(saved: Saved, suggestion: Suggestion | null): Draft {
  const suggested = suggestion?.result?.profile;
  const items = {} as Draft["items"];
  const asSource = (fact: Fact, isSaved: boolean): Source => ({ ...fact, saved: isSaved });

  for (const { name } of SINGLE_FACTS) {
    const old = saved.facts[name];
    const found = suggested?.product[name];
    const sources = [
      ...(old ? [asSource(old, true)] : []),
      ...(found && found.text !== old?.text ? [asSource(found, false)] : []),
    ];
    items[name] = [newItem(sources[0]?.text, sources)];
  }
  for (const { name } of FACT_LISTS) {
    const old = saved.facts[name];
    const known = new Set(old.map(({ text }) => keyOf(text)));
    const found = suggested?.product[name].filter(({ text }) => !known.has(keyOf(text))) ?? [];
    items[name] = [
      ...old.map((fact) => newItem(fact.text, [asSource(fact, true)])),
      ...found.map((fact) => newItem(fact.text, [asSource(fact, false)])),
    ];
  }
  for (const { name } of DISCOVERY_LISTS) {
    const known = new Set(saved.lists?.[name].map(keyOf));
    // Without the permission they are only shown, never part of what is sent.
    const found = saved.lists ? (suggested?.[name] ?? []) : [];
    items[name] = found
      .filter(({ text }) => !known.has(keyOf(text)))
      .map((fact) => newItem(fact.text, [asSource(fact, false)]));
  }
  return { website: suggestion?.website_url ?? saved.websiteUrl ?? "", items };
}

const isFilled = ({ text }: DraftItem) => text.trim() !== "";

function toSend(item: DraftItem) {
  return { text: item.text.trim(), origin: sourceOf(item)?.origin ?? "user" };
}

/** Only texts and where they came from. Quotes and page addresses stay behind. */
export function confirmationBody(draft: Draft, version: number) {
  const listOf = (name: ListName) => draft.items[name].filter(isFilled).map(toSend);
  const product = Object.fromEntries([
    ...SINGLE_FACTS.map(({ name }) => {
      const [item] = draft.items[name];
      return [name, isFilled(item) ? toSend(item) : null];
    }),
    ...FACT_LISTS.map(({ name }) => [name, listOf(name)]),
  ]);
  const lists = Object.fromEntries(DISCOVERY_LISTS.map(({ name }) => [name, listOf(name)]));
  return { version, website_url: draft.website.trim() || null, product, ...lists };
}

/** Messages by item id, by list name, or under "website". */
export type Problems = Record<string, string>;

/** Turns places such as "product.core_features.2.text" back into the items that were sent. */
export function problemsFrom(fields: readonly FieldProblem[], draft: Draft): Problems {
  const problems: Problems = {};
  for (const { field, message } of fields) {
    const [name, index] = field.replace(/^product\./, "").split(".");
    const items = Object.hasOwn(draft.items, name) ? draft.items[name as FieldName] : [];
    const isSingle = SINGLE_FACTS.some((single) => single.name === name);
    const item = isSingle ? items[0] : items.filter(isFilled)[Number(index)];
    problems[name === "website_url" ? "website" : (item?.id ?? name)] ??= message;
  }
  return problems;
}
