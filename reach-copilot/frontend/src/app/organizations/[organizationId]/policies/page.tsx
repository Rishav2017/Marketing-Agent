import type { Metadata } from "next";
import { Policies } from "./policies";

export const metadata: Metadata = { title: "Subreddit rules" };

export default function PoliciesPage() {
  return <Policies />;
}
