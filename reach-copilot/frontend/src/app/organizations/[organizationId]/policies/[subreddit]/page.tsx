import type { Metadata } from "next";
import { SubredditRules } from "./subreddit-rules";

type Props = PageProps<"/organizations/[organizationId]/policies/[subreddit]">;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { subreddit } = await params;
  return { title: `Rules of r/${subreddit.toLowerCase()}` };
}

export default async function SubredditRulesPage({ params }: Props) {
  const { subreddit } = await params;
  return <SubredditRules subreddit={subreddit.toLowerCase()} />;
}
