import type { Metadata } from "next";
import { SubredditApp } from "./subreddit-app";

export const metadata: Metadata = { title: "Subreddit app" };

export default function SubredditAppPage() {
  return <SubredditApp />;
}
