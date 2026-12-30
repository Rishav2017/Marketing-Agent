import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { linkClass } from "@/components/ui/link-class";
import type { Source } from "./data";

export const isWebAddress = (url: string) => /^https?:\/\//i.test(url);

/** The address came from an AI engine, so it is shown in full and only web links open. */
export function SourceLink({ source }: { source: Source }) {
  if (!isWebAddress(source.url)) return <span className="wrap-anywhere">{source.url}</span>;
  return (
    <a
      href={source.url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className={`${linkClass} wrap-anywhere`}
    >
      {source.url}
      <ExternalLink aria-hidden className="ml-1 inline size-3.5" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function SourceKind({ source }: { source: Source }) {
  if (source.thread_platform === "reddit") {
    return (
      <Badge tone="accent">
        Reddit thread{source.community ? ` in r/${source.community}` : ""}
      </Badge>
    );
  }
  if (source.thread_platform) return <Badge tone="accent">Discussion thread</Badge>;
  if (source.own_site) return <Badge tone="success">Your site</Badge>;
  return <Badge>Web page</Badge>;
}
