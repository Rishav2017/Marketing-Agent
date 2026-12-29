import type { Metadata } from "next";
import { PublishedReply } from "./published-reply";

export const metadata: Metadata = { title: "Published reply" };

export default async function PublishedReplyPage({
  params,
}: PageProps<"/organizations/[organizationId]/published/[publishedReplyId]">) {
  const { publishedReplyId } = await params;
  return <PublishedReply key={publishedReplyId} id={publishedReplyId} />;
}
