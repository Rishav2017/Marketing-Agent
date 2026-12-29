import type { Metadata } from "next";
import { Opportunity } from "./opportunity";

export const metadata: Metadata = { title: "Opportunity" };

export default async function OpportunityPage({
  params,
}: PageProps<"/organizations/[organizationId]/opportunities/[threadId]">) {
  const { threadId } = await params;
  return <Opportunity key={threadId} threadId={threadId} />;
}
