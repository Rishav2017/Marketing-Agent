import type { Metadata } from "next";
import { VisitsAndLeads } from "./visits-and-leads";

export const metadata: Metadata = { title: "Visits and leads" };

export default function VisitsAndLeadsPage() {
  return <VisitsAndLeads />;
}
