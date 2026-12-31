import type { z } from "zod";
import type { Tx } from "./db/client";
import type { Deps } from "./deps";

/**
 * The capability contract, v0. See docs/AGENT_STANDARD.md.
 *
 * A capability is one vertical slice ("seo-article", "seo-audit"): an input
 * schema, the tools it uses, and the code that creates its row and starts its
 * durable workflow. Kept deliberately small; bump CONTRACT_VERSION when a field
 * changes meaning.
 */
export const CONTRACT_VERSION = 0;

/** The Deps entries a capability may declare as tools. */
export const TOOL_KEYS = ["model", "researchTools", "cms", "crawler", "threadSearch", "threadResearch", "seoData"] as const satisfies readonly (keyof Deps)[];
export type ToolKey = (typeof TOOL_KEYS)[number];

/** Tables a capability's run row can live in. A new table is added here with its migration. */
export const ENTITIES = ["runs", "audits", "reddit_scans", "domain_reports", "position_checks", "linkedin_batches", "facebook_batches", "ad_plans", "x_batches"] as const;
export type Entity = (typeof ENTITIES)[number];

export type Started = { id: string; statusPath: string };

/**
 * One thing a capability produced, in the common shape the brain's results board holds.
 * A capability reports everything current each time it is asked; the board keeps in step.
 */
export type ReportedResult = {
  /** snake_case, e.g. "audit_finding". Rules look results up by kind. */
  kind: string;
  /** Identity within the kind, stable from one report to the next. */
  key: string;
  /** The capability's own row it came from (a run, an audit, a scan), or null. */
  entityId: string | null;
  /** What it is about: a page, a keyword, a subreddit. */
  subject: string;
  /** One line for people. May hold text from the web: it is shown, never obeyed. */
  summary: string;
  score: number | null;
  /** What a rule needs to turn this into another capability's input. */
  data: Record<string, unknown>;
  at: Date;
};

export type Capability<Input = unknown> = {
  contractVersion: typeof CONTRACT_VERSION;
  /** kebab-case, unique in the registry, e.g. "seo-article". */
  id: string;
  title: string;
  summary: string;
  /** Validates and normalises what the caller sends before anything is created. */
  inputSchema: z.ZodType<Input>;
  /** Every Deps tool the capability's workflow uses. */
  requiredTools: readonly ToolKey[];
  /** Reserved for permissions. Empty for now. */
  requiredScopes: readonly string[];
  /** The table the run row is created in. */
  entity: Entity;
  /** Where a person watches one run, e.g. /runs/:id. */
  statusPath: (id: string) => string;
  /** Creates the row under the org's RLS and starts the workflow with [orgId, id]. */
  createAndStart: (orgId: string, input: Input) => Promise<Started>;
  /**
   * Optional: what this capability has produced for the org, read under the org's RLS.
   * This is how an agent reports to the brain. Without it the brain cannot build on its work.
   */
  results?: (tx: Tx) => Promise<ReportedResult[]>;
};

/** Checks the input type against the schema where the capability is written. */
export function defineCapability<Input>(capability: Capability<Input>): Capability<Input> {
  return capability;
}

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/** Returns what is wrong with a capability; an empty list means it conforms. */
export function validateCapability(candidate: unknown): string[] {
  if (typeof candidate !== "object" || candidate === null) return ["not an object"];
  const c = candidate as Record<string, unknown>;
  const problems: string[] = [];
  const text = (key: string) => typeof c[key] === "string" && (c[key] as string).trim().length > 0;

  if (c.contractVersion !== CONTRACT_VERSION) problems.push(`contractVersion must be ${CONTRACT_VERSION}`);
  if (typeof c.id !== "string" || !KEBAB.test(c.id)) problems.push("id must be kebab-case, e.g. seo-article");
  if (!text("title")) problems.push("title is missing");
  if (!text("summary")) problems.push("summary is missing");

  const schema = c.inputSchema as { safeParse?: unknown } | undefined;
  if (!schema || typeof schema.safeParse !== "function") problems.push("inputSchema must be a Zod schema");

  if (!Array.isArray(c.requiredTools)) {
    problems.push("requiredTools must be an array");
  } else {
    const known: readonly unknown[] = TOOL_KEYS;
    for (const tool of c.requiredTools) {
      if (!known.includes(tool)) problems.push(`requiredTools: "${String(tool)}" is not a Deps tool`);
    }
    if (new Set(c.requiredTools).size !== c.requiredTools.length) problems.push("requiredTools has a duplicate");
  }

  if (!Array.isArray(c.requiredScopes) || c.requiredScopes.some((s) => typeof s !== "string")) {
    problems.push("requiredScopes must be an array of strings");
  }
  if (!(ENTITIES as readonly unknown[]).includes(c.entity)) {
    problems.push(`entity must be one of: ${ENTITIES.join(", ")}`);
  }

  if (typeof c.statusPath !== "function") {
    problems.push("statusPath is missing");
  } else {
    const path: unknown = c.statusPath("example-id");
    if (typeof path !== "string" || !path.startsWith("/") || !path.includes("example-id")) {
      problems.push("statusPath(id) must return an app path that contains the id");
    }
  }
  if (typeof c.createAndStart !== "function") problems.push("createAndStart is missing");
  if (c.results !== undefined && typeof c.results !== "function") problems.push("results must be a function");

  return problems;
}

/** Validates a whole registry, including that ids are unique. Throws with every problem found. */
export function assertCapabilities(list: readonly unknown[]): void {
  const problems: string[] = [];
  const seen = new Set<unknown>();
  list.forEach((candidate, i) => {
    const id = (candidate as { id?: unknown } | null)?.id;
    const label = typeof id === "string" ? id : `#${i}`;
    for (const problem of validateCapability(candidate)) problems.push(`${label}: ${problem}`);
    if (seen.has(id)) problems.push(`${label}: id is registered twice`);
    seen.add(id);
  });
  if (problems.length) throw new Error(`Capability registry is invalid:\n  ${problems.join("\n  ")}`);
}
