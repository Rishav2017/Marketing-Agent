import type { Metadata } from "next";
import { Replies } from "./replies";

export const metadata: Metadata = { title: "Reply Studio" };

export default function RepliesPage() {
  return <Replies />;
}
