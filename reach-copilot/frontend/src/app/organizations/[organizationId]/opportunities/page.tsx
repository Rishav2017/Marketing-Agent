import type { Metadata } from "next";
import { Opportunities } from "./opportunities";

export const metadata: Metadata = { title: "Opportunities" };

export default function OpportunitiesPage() {
  return <Opportunities />;
}
