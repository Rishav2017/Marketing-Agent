import { parseThreadLink } from "../reddit/links";
import type { Tool } from "./mcp";

/**
 * Turns our search into a call that a tool understands, and its answer into results.
 * Ported from Reach Copilot (reach_copilot/research/matching.py).
 *
 * Tools name their inputs and outputs differently. Which tool and inputs to use is read
 * from what the server says about itself, so most search tools work without code of
 * their own. Dialog's needs its own shape, because it hides the search behind one
 * general tool; the self-hosted reddit-research-mcp has the same shape.
 */

// Dialog's: https://github.com/dialog-tools/reddit-research-mcp
const DIALOG_TOOL = "execute_operation";
const DIALOG_LIST = "discover_operations";

const QUERY = ["query", "q", "search_query", "searchquery", "search", "keywords", "keyword", "term"];
const COMMUNITY = ["subreddit", "subreddit_name", "subredditname", "community"];
const PERIOD = ["time_filter", "timefilter", "time", "t", "time_range", "timeframe", "period"];
const LIMIT = ["limit", "max_results", "maxresults", "num_results", "numresults", "count", "num"];
// Some want to be told in words what the search is for.
const GOAL = ["objective", "goal", "intent", "purpose"];
// A tool with such a word in its name may change something, so it is never called.
const WRITES = /post_|_post$|create|send|submit|delete|remove|update|edit|vote|reply|message|save|write/;

const LINKS = ["permalink", "url", "link", "href"];
const TITLES = ["title", "name", "headline"];
const SNIPPETS = ["selftext", "snippet", "description", "text", "content", "body", "summary"];
const DATES = ["created_utc", "created_at", "published_at", "publisheddate", "published_date", "date"];
const MAX_DEPTH = 12;

const LINK_IN_TEXT = /https?:\/\/(?:[a-z]+\.)?reddit\.com\/r\/[^\s)\]>"']+/gi;
const WHOLE_LINK = /^https?:\/\/(?:[a-z]+\.)?reddit\.com\/r\/[^\s)\]>"']+$/i;
const MARKDOWN_TITLE = /\[([^\]]+)\]\($/;
const TITLE_LINE = /^\W*title\W+(.+)$/gim;

export type Period = "day" | "week";
export type SearchRequest = { terms: string; subreddit: string | null; period: Period; limit: number };

/** How to search with one tool. */
export type SearchCall = {
  tool: string;
  query: string;
  community: string;
  period: string;
  limit: string;
  goal: string;
  /** Reddit's own search does not know "site:", and one of the whole web needs it. */
  searchesReddit: boolean;
};

export function argumentsFor(call: SearchCall, request: SearchRequest): Record<string, unknown> {
  const { terms, subreddit, period, limit } = request;
  if (call.tool === DIALOG_TOOL) {
    return {
      operation_id: "search_subreddit",
      parameters: { subreddit_name: subreddit ?? "all", query: terms, sort: "relevance", time_filter: period, limit },
    };
  }
  const found: Record<string, unknown> = {};
  if (call.community) {
    found[call.query] = terms;
    found[call.community] = subreddit ?? "all";
  } else if (call.searchesReddit) {
    found[call.query] = subreddit ? `subreddit:${subreddit} ${terms}` : terms;
  } else {
    found[call.query] = subreddit ? `site:reddit.com/r/${subreddit} ${terms}` : `site:reddit.com ${terms}`;
  }
  if (call.period) found[call.period] = period;
  if (call.limit) found[call.limit] = limit;
  if (call.goal) {
    found[call.goal] = `Reddit threads in ${subreddit ? `r/${subreddit}` : "any subreddit"} where people discuss: ${terms}`;
  }
  return found;
}

/** The tool that searches Reddit best, or null if none of them searches. */
export function chooseSearch(tools: Tool[]): SearchCall | null {
  const names = new Set(tools.map((t) => t.name));
  if (names.has(DIALOG_TOOL) && names.has(DIALOG_LIST)) {
    return { tool: DIALOG_TOOL, query: "", community: "", period: "", limit: "", goal: "", searchesReddit: true };
  }
  let best: { points: number; call: SearchCall } | null = null;
  for (const tool of tools) {
    const rated = rate(tool);
    if (rated && (!best || rated.points > best.points)) best = rated;
  }
  return best?.call ?? null;
}

function rate(tool: Tool): { points: number; call: SearchCall } | null {
  const name = tool.name.toLowerCase();
  const properties = tool.inputSchema.properties;
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties) ||
    !/search|find|query/.test(name) ||
    WRITES.test(name) ||
    tool.annotations.destructiveHint ||
    tool.annotations.readOnlyHint === false
  ) {
    return null;
  }
  const props = properties as Record<string, unknown>;
  const named = (options: string[], periods = false) => {
    for (const option of options) {
      for (const [given, about] of Object.entries(props)) {
        const info = about && typeof about === "object" ? (about as Record<string, unknown>) : {};
        if (given.toLowerCase() === option && (!periods || acceptsPeriods(info))) return given;
      }
    }
    return "";
  };
  const call: SearchCall = {
    tool: tool.name,
    query: named(QUERY),
    community: named(COMMUNITY),
    period: named(PERIOD, true),
    limit: named(LIMIT),
    goal: named(GOAL),
    searchesReddit: name.includes("reddit") || Boolean(named(COMMUNITY)),
  };
  const required = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required : [];
  const filled = new Set([call.query, call.community, call.period, call.limit, call.goal]);
  if (!call.query || !required.every((r) => filled.has(String(r)))) return null;
  const aboutReddit = `${name} ${tool.description.toLowerCase()}`.includes("reddit");
  const findsPeople = /user|comment|subreddits|communit/.test(name);
  const points =
    8 * Number(call.searchesReddit) + 4 * Number(aboutReddit) + 2 * Number(Boolean(call.community)) +
    Number(Boolean(call.period)) - 6 * Number(findsPeople);
  return { points, call };
}

/** Whether "day", "week" and "all" are among its values, as far as it says. */
function acceptsPeriods(about: Record<string, unknown>): boolean {
  const allowed = about.enum;
  if (allowed === undefined) {
    return (about.type ?? "string") === "string" && JSON.stringify(about).toLowerCase().includes("week");
  }
  if (!Array.isArray(allowed)) return false;
  const values = new Set(allowed.map(String));
  return ["day", "week", "all"].every((v) => values.has(v));
}

/** Dialog reports problems inside an answer that looks successful. */
export function failureIn(answer: unknown[]): string | null {
  for (const part of answer) {
    if (part && typeof part === "object" && (part as Record<string, unknown>).success === false) {
      return String((part as Record<string, unknown>).error ?? "unknown").slice(0, 200);
    }
  }
  return null;
}

export type FoundThread = { url: string; title: string; snippet: string; postedAt: Date | null };

/**
 * The Reddit threads in an answer, in its order, once each. Everything else in it is
 * dropped. That includes the names of authors, which we must not keep.
 */
export function readResults(answer: unknown[], limit: number): FoundThread[] {
  const results = new Map<string, FoundThread>();
  for (const part of answer) {
    for (const found of candidates(part, 0)) {
      const link = parseThreadLink(found.url);
      if (!link || results.has(link.externalId)) continue;
      results.set(link.externalId, {
        // The link as given, which names the subreddit. The scan makes it canonical when storing.
        url: found.url,
        title: found.title.slice(0, 300),
        snippet: found.snippet.slice(0, 500),
        postedAt: readMoment(found.date),
      });
      if (results.size === limit) return [...results.values()];
    }
  }
  return [...results.values()];
}

type Candidate = { url: string; title: string; snippet: string; date: unknown };

/** Everything in the answer that has a Reddit link and a title. */
function* candidates(value: unknown, depth: number): Generator<Candidate> {
  if (depth > MAX_DEPTH) return;
  if (typeof value === "string") {
    yield* inText(value);
  } else if (Array.isArray(value)) {
    for (const item of value) yield* candidates(item, depth + 1);
  } else if (value && typeof value === "object") {
    const fields = Object.fromEntries(Object.entries(value).map(([k, v]) => [k.toLowerCase(), v]));
    const title = firstText(fields, TITLES);
    const url = LINKS.map((key) => redditLink(fields[key])).find(Boolean);
    if (url && title) {
      yield { url, title, snippet: firstText(fields, SNIPPETS), date: DATES.map((k) => fields[k]).find(Boolean) ?? null };
      return;
    }
    for (const item of Object.values(value)) {
      if (item && typeof item === "object") yield* candidates(item, depth + 1);
    }
  }
}

function redditLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (value.startsWith("/r/")) return `https://www.reddit.com${value}`;
  return WHOLE_LINK.test(value) ? value : null;
}

const firstText = (fields: Record<string, unknown>, names: string[]) =>
  (names.map((n) => fields[n]).find((v) => typeof v === "string" && v.trim()) as string | undefined) ?? "";

/** Links in plain text, with the title just before each. */
function* inText(text: string): Generator<Candidate> {
  let start = 0;
  for (const link of text.matchAll(LINK_IN_TEXT)) {
    const before = text.slice(start, link.index);
    start = link.index + link[0].length;
    const named = MARKDOWN_TITLE.exec(before);
    const titles = named ? [named[1]] : [...before.matchAll(TITLE_LINE)].map((m) => m[1]);
    if (titles.length) {
      yield { url: link[0].replace(/[.,;:*]+$/, ""), title: titles[titles.length - 1].replace(/^[ *]+|[ *]+$/g, ""), snippet: "", date: null };
    }
  }
}

/** Seconds since 1970, or a date in the usual written form. Null if it is neither. */
export function readMoment(value: unknown): Date | null {
  let date: Date;
  if (typeof value === "number" || (typeof value === "string" && /^\d+(\.\d+)?$/.test(value))) {
    date = new Date(Number(value) * 1000);
  } else if (typeof value === "string" && value) {
    // A date without a time zone is taken as UTC.
    date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  } else return null;
  const year = date.getUTCFullYear();
  return Number.isNaN(date.getTime()) || year < 2005 || year > 2100 ? null : date;
}
