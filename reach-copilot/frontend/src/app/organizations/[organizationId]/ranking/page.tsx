import type { Metadata } from "next";
import { RankingThreads } from "./ranking-threads";

export const metadata: Metadata = { title: "Ranking threads" };

export default function RankingPage() {
  return <RankingThreads />;
}
