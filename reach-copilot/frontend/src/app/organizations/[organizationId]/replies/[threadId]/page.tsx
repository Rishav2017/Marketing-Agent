import type { Metadata } from "next";
import { Studio } from "./studio";

export const metadata: Metadata = { title: "Reply Studio" };

export default async function StudioPage({
  params,
}: PageProps<"/organizations/[organizationId]/replies/[threadId]">) {
  const { threadId } = await params;
  return <Studio key={threadId} threadId={threadId} />;
}
