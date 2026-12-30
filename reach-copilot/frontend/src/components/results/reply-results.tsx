"use client";

import { Results } from "./results";

/** Visits and leads of one published reply, for the page /published/[id]. Needs view_analytics. */
export function ReplyResults({ publishedReplyId }: { publishedReplyId: string }) {
  return <Results publishedReplyId={publishedReplyId} />;
}
