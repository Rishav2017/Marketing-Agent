import type { Metadata } from "next";
import { PublishedReplies } from "./published-replies";

export const metadata: Metadata = { title: "Published Replies" };

export default function PublishedRepliesPage() {
  return <PublishedReplies />;
}
