import Link from "next/link";
import { LoadProblem } from "@/components/load-problem";
import { threadTitle } from "@/components/threads/wording";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { useOrganization } from "@/lib/organization";
import type { AttentionGroup, AttentionItem, OverviewQuery } from "./overview-api";

interface Words {
  title: (total: number) => string;
  /** The page with all of them. */
  all: string;
  /** The page where one is dealt with. */
  path: (item: AttentionItem) => string;
  name: (item: AttentionItem) => string;
}

const thread = ({ name, community }: AttentionItem) => threadTitle({ title: name, community });
const subreddit = ({ name }: AttentionItem) => `r/${name}`;
const toReply = ({ id }: AttentionItem) => `/replies/${id}`;
const toRules = ({ name }: AttentionItem) => `/policies/${encodeURIComponent(name ?? "")}`;
const named = ({ name }: AttentionItem) => name ?? "";

// The kinds in src/reach_copilot/overview/attention.py.
const KINDS: Record<string, Words> = {
  replies_to_post: {
    title: (total) => (total === 1 ? "1 approved reply to post" : `${total} approved replies to post`),
    all: "/replies?state=approved",
    path: toReply,
    name: thread,
  },
  replies_to_approve: {
    title: (total) =>
      total === 1 ? "1 reply waits for your approval" : `${total} replies wait for your approval`,
    all: "/replies",
    path: toReply,
    name: thread,
  },
  replies_to_check: {
    title: (total) =>
      total === 1
        ? "1 published reply to look at again"
        : `${total} published replies to look at again`,
    all: "/published?sort=needs_check",
    path: ({ id }) => `/published/${id}`,
    name: thread,
  },
  scans_failed: {
    title: (total) => (total === 1 ? "The last scan failed" : "The last scans failed"),
    all: "/ranking",
    path: ({ name }) => `/${name}`,
    name: ({ name }) => (name === "fresh" ? "Scan for fresh threads" : "Scan of Google rankings"),
  },
  discovery_paused: {
    title: () => "Discovery is paused",
    all: "/ranking",
    path: () => "/ranking",
    name: named,
  },
  sources_failed: {
    title: (total) =>
      total === 1
        ? "1 knowledge source could not be read"
        : `${total} knowledge sources could not be read`,
    all: "/knowledge",
    path: () => "/knowledge",
    name: named,
  },
  rules_to_confirm: {
    title: (total) =>
      total === 1 ? "The rules of 1 subreddit to confirm" : `The rules of ${total} subreddits to confirm`,
    all: "/policies",
    path: toRules,
    name: subreddit,
  },
  rules_to_recheck: {
    title: (total) =>
      total === 1
        ? "The rules of 1 subreddit are due for a new check"
        : `The rules of ${total} subreddits are due for a new check`,
    all: "/policies",
    path: toRules,
    name: subreddit,
  },
  usage_near_limit: {
    title: (total) => (total === 1 ? "A limit is almost used up" : "Limits are almost used up"),
    all: "/settings/usage",
    path: () => "/settings/usage",
    name: named,
  },
};

export function AttentionList({
  groups,
  incomplete,
  query,
}: {
  groups: readonly AttentionGroup[];
  /** Whether something could not be checked. */
  incomplete: boolean;
  query: OverviewQuery;
}) {
  const known = groups.filter(({ kind }) => KINDS[kind]);
  return (
    <Card title="Needs your attention">
      {known.length > 0 && (
        <ul className="flex flex-col divide-y divide-line">
          {known.map((group) => (
            <Group key={group.kind} group={group} />
          ))}
        </ul>
      )}
      {known.length === 0 && !incomplete && (
        <p className="text-muted">Nothing waits for you right now.</p>
      )}
      {incomplete && (
        <LoadProblem title="Not everything could be checked" query={query} />
      )}
    </Card>
  );
}

function Group({ group: { kind, total, items } }: { group: AttentionGroup }) {
  const { pagePath } = useOrganization();
  const { title, all, path, name } = KINDS[kind];
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
      <h3 className="font-medium">
        {items.length > 0 ? (
          title(total)
        ) : (
          <Link href={pagePath(all)} className={linkClass}>
            {title(total)}
          </Link>
        )}
      </h3>
      {items.length > 0 && (
        <ul className="flex flex-col gap-2">
          {items.map((item, index) => (
            <li key={index} className="flex flex-col items-start gap-0.5">
              <Link href={pagePath(path(item))} className={`${linkClass} wrap-anywhere`}>
                {name(item)}
              </Link>
              {(item.detail || item.community) && (
                <p className="text-small wrap-anywhere text-muted">
                  {item.detail ?? `r/${item.community}`}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {total > items.length && items.length > 0 && (
        <Link href={pagePath(all)} className={`${linkClass} self-start text-small`}>
          See all {total}
          <span className="sr-only">: {title(total)}</span>
        </Link>
      )}
    </li>
  );
}
