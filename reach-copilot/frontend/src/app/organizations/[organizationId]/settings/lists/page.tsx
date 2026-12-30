import type { Metadata } from "next";
import { SearchLists } from "./search-lists";

export const metadata: Metadata = { title: "Search lists" };

export default function SearchListsPage() {
  return <SearchLists />;
}
