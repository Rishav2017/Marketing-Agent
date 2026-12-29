import type { Metadata } from "next";
import { Searches } from "./searches";

export const metadata: Metadata = { title: "Searches" };

export default function SearchesPage() {
  return <Searches />;
}
