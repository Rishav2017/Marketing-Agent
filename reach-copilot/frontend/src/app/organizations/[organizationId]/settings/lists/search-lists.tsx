"use client";

import { useSearchParams } from "next/navigation";
import { Tabs } from "@/components/ui/tabs";
import { useOrganization } from "@/lib/organization";
import { NotAllowed } from "../parts";
import { ItemList } from "./item-list";
import { lists } from "./lists";

/** Search queries have a page of their own. */
const names = ["keywords", "competitors", "subreddits"] as const;

export function SearchLists() {
  const { can } = useOrganization();
  return can("view_work") ? <Lists /> : <NotAllowed who="Analysts see results only." />;
}

function Lists() {
  const asked = useSearchParams()?.get("list");
  return (
    <Tabs
      label="Search lists"
      value={names.find((name) => name === asked) ?? "keywords"}
      // Next.js follows this, so each list has its own address.
      onValueChange={(name) => window.history.replaceState(null, "", `?list=${name}`)}
      tabs={names.map((name) => ({
        value: name,
        label: lists[name].title,
        content: <ItemList list={name} />,
      }))}
    />
  );
}
