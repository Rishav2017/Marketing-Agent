import type { Capability } from "../capability";
import type { Db, Tx } from "../db/client";
import { refreshMemory } from "../brand/memory";
import { syncOutcomesIfStale } from "../outcomes/backfill";
import { loadBoard, refreshBoard } from "./board";
import { loadStrategy } from "../strategy/strategy";
import { loadOutcomeSignals, priorityOf } from "./outcomes";
import { place } from "./strategy";
import { RULES, type Editable, type Rule, type RuleContext } from "./rules";

/** A chain stops here: results this deep, or deeper, propose nothing more. */
export const MAX_DEPTH = 2;
/** Most open proposals one rule may have, so one busy agent cannot flood the queue. */
export const MAX_OPEN_PER_RULE = 5;

export type Proposal = {
  id: string;
  rule: string;
  capability: string;
  title: string;
  reason: string;
  input: Record<string, unknown>;
  editable: Editable[];
  evidence: { id: string; kind: string; summary: string; subject: string }[];
  depth: number;
  /** 0 unless this organisation's outcomes moved it up; then `priorityReason` says which figures did. */
  priority: number;
  priorityReason: string | null;
  /** 1 when the rule serves the strategy's goal: listed before every tier-0 suggestion. */
  tier: number;
  strategyVersion: number | null;
  status: "proposed" | "starting" | "started" | "dismissed" | "withdrawn";
  lastError: string | null;
  startedPath: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  createdAt: Date;
};

type Row = {
  id: string;
  rule: string;
  capability: string;
  title: string;
  reason: string;
  input: Record<string, unknown>;
  editable: Editable[];
  evidence: Proposal["evidence"];
  depth: number;
  priority: number;
  priority_reason: string | null;
  tier: number;
  strategy_version: number | null;
  status: Proposal["status"];
  last_error: string | null;
  started_path: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: Date;
};
const COLUMNS = `id, rule, capability, title, reason, input, editable, evidence, depth, priority, priority_reason, tier, strategy_version, status, last_error, started_path, decided_by, decided_at, created_at`;
const toProposal = (r: Row): Proposal => ({
  id: r.id,
  rule: r.rule,
  capability: r.capability,
  title: r.title,
  reason: r.reason,
  input: r.input,
  editable: r.editable,
  evidence: r.evidence,
  depth: r.depth,
  priority: r.priority,
  priorityReason: r.priority_reason,
  tier: r.tier,
  strategyVersion: r.strategy_version,
  status: r.status,
  lastError: r.last_error,
  startedPath: r.started_path,
  decidedBy: r.decided_by,
  decidedAt: r.decided_at,
  createdAt: r.created_at,
});

/**
 * One pass of the brain: read what the agents report, then let every rule propose.
 * - A proposal exists once per rule and key, so nothing is proposed twice and a
 *   dismissed one stays dismissed.
 * - Evidence at MAX_DEPTH proposes nothing: agents cannot feed each other for ever.
 * - A proposal whose evidence is gone (the page was fixed, the article now exists)
 *   is withdrawn, and comes back if the evidence does.
 * - Outcomes are inputs to the rules, read once per pass for this organisation. Rules still decide.
 * - One keyword gets one article suggestion: when two rules propose an article for the same
 *   keyword, the rule earlier in the table keeps it and the later one proposes nothing for it.
 * - The strategy orders and suppresses (src/brain/strategy.ts). A channel with no share proposes
 *   nothing and its open suggestions are withdrawn; they return if the share does.
 */
export async function runBrain(
  tx: Tx,
  orgId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each capability has its own input type
  capabilities: readonly Capability<any>[],
  ctx: RuleContext,
  rules: readonly Rule[] = RULES,
): Promise<void> {
  await refreshBoard(tx, orgId, capabilities);
  const board = await loadBoard(tx);
  const known = new Set(capabilities.map((c) => c.id));
  // Outcomes from Markie's own tables are brought up to date first (no outside call, no model).
  await syncOutcomesIfStale(tx, orgId);
  const outcomes = ctx.outcomes ?? (await loadOutcomeSignals(tx, ctx.now));
  const strategy = ctx.strategy === undefined ? await loadStrategy(tx) : ctx.strategy;
  // The memory the writing steps read is rebuilt from the same outcomes (code only, no model).
  await refreshMemory(tx, orgId, ctx.now, outcomes);
  ctx = { ...ctx, outcomes, strategy };
  /** Article keywords already proposed in this pass, and by which rule. */
  const articleKeywords = new Map<string, string>();

  for (const rule of rules) {
    if (!known.has(rule.capability)) continue;
    // Placed by the channel of the work the rule proposes. A channel with no share proposes nothing.
    const suppressed = place(rule, strategy, { priority: 0, reason: null }).suppressed;
    const drafts = (suppressed ? [] : rule.propose(board, ctx))
      .map((draft) => ({ draft, depth: Math.max(0, ...draft.evidence.map((e) => e.depth)) }))
      .filter(({ depth }) => depth < MAX_DEPTH)
      .filter(({ draft }) => {
        if (rule.capability !== "seo-article") return true;
        const keyword = typeof draft.input.keyword === "string" ? draft.input.keyword.trim().toLowerCase() : "";
        if (!keyword) return true;
        const holder = articleKeywords.get(keyword) ?? rule.id;
        articleKeywords.set(keyword, holder);
        return holder === rule.id;
      });
    const keys = drafts.map(({ draft }) => draft.key);

    await tx.query(
      `update brain_proposals set status = 'withdrawn', updated_at = now()
        where rule = $1 and status = 'proposed' and not (key = any($2::text[]))`,
      [rule.id, keys],
    );
    const [{ open }] = await tx.query<{ open: number }>(
      `select count(*)::int as open from brain_proposals where rule = $1 and status = 'proposed'`,
      [rule.id],
    );
    let room = MAX_OPEN_PER_RULE - open;

    for (const { draft, depth } of drafts) {
      const evidence = draft.evidence.map((e) => ({ id: e.id, kind: e.kind, summary: e.summary, subject: e.subject }));
      // Only article suggestions are ordered by outcomes: the comparison is between keywords.
      const placed = place(
        rule,
        strategy,
        rule.capability === "seo-article" && rule.id !== "climber-supporting-article" && typeof draft.input.keyword === "string"
          ? priorityOf(draft.input.keyword, outcomes)
          : { priority: 0, reason: null },
      );
      if (placed.suppressed) continue;
      const values = [rule.id, draft.key, draft.title, draft.reason, JSON.stringify(draft.input), JSON.stringify(draft.editable), JSON.stringify(evidence), depth, placed.priority, placed.reason, placed.tier, placed.strategyVersion];
      const set = `title = $3, reason = $4, input = $5::text::jsonb, editable = $6::text::jsonb, evidence = $7::text::jsonb, depth = $8, priority = $9, priority_reason = $10, tier = $11, strategy_version = $12, updated_at = now()`;
      // Keep an open proposal current. One a person decided is never touched.
      const open = await tx.query(`update brain_proposals set ${set} where rule = $1 and key = $2 and status = 'proposed' returning id`, values);
      if (open.length) continue;
      const [existing] = await tx.query<{ status: string }>(`select status from brain_proposals where rule = $1 and key = $2`, [rule.id, draft.key]);
      if (existing && existing.status !== "withdrawn") continue;
      if (room <= 0) continue;
      if (existing) {
        // The evidence is back: so is the proposal.
        await tx.query(`update brain_proposals set ${set}, status = 'proposed' where rule = $1 and key = $2 and status = 'withdrawn'`, values);
        room--;
        continue;
      }
      const added = await tx.query(
        `insert into brain_proposals (org_id, rule, key, capability, title, reason, input, editable, evidence, depth, priority, priority_reason, tier, strategy_version)
         values ($13, $1, $2, $14, $3, $4, $5::text::jsonb, $6::text::jsonb, $7::text::jsonb, $8, $9, $10, $11, $12)
         on conflict (org_id, rule, key) do nothing returning id`,
        [...values, orgId, rule.capability],
      );
      if (added.length) room--;
    }
  }
}

export async function listProposals(tx: Tx): Promise<Proposal[]> {
  const rows = await tx.query<Row>(
    `select ${COLUMNS} from brain_proposals where status <> 'withdrawn' order by (status = 'proposed') desc, (case when status = 'proposed' then tier else 0 end) desc, (case when status = 'proposed' then priority else 0 end) desc, coalesce(decided_at, created_at) desc limit 100`,
  );
  return rows.map(toProposal);
}

/** Model cost of all agents and of the brain's chat for this org in the past 7 days: what the weekly budget is measured against. */
export async function weeklySpend(tx: Tx): Promise<number> {
  const [row] = await tx.query<{ cost: number }>(
    `select (
       (select coalesce(sum(cost_usd), 0) from node_runs where created_at > now() - interval '7 days') +
       (select coalesce(sum(cost_usd), 0) from brain_messages where created_at > now() - interval '7 days')
     )::float8 as cost`,
  );
  return row.cost;
}

export type Decision =
  | { ok: true; path: string }
  | { ok: false; reason: "not-found" | "budget" | "invalid-input" | "refused" | "failed"; detail?: string };

/** What a capability said when it refused to start, for the person who approved. */
const REFUSALS: Record<string, string> = {
  NoRedditProfile: "The Reddit agent has no profile yet. Fill in “What to look for” on the Reddit page first.",
  FreshUnavailable: "New-thread scans are temporarily unavailable.",
  ResearchLimitReached: "Your organisation has used its new-thread searches for today.",
  NoProductProfile: "There is no product profile yet. Fill in “What to look for” on the Reddit page first: the post agents write from it.",
  PlanLimitReached: "Your organisation has used its ad plans for today.",
  DraftLimitReached: "Your organisation has used its drafts for today.",
  NoTrackedKeywords: "There are no keywords to check. Add some under Position Tracking first.",
  LookupLimitReached: "Your organisation has used its domain lookups for today.",
};

/**
 * Starts the proposed work through the registry, once. The proposal is claimed
 * first, so a double click or a replayed request cannot start it twice. Only the
 * fields the rule marked editable can be changed, and the whole input is checked
 * against the capability's own schema before anything is created.
 */
export async function approveProposal(
  deps: { db: Db; brainWeeklyCostUsd: number },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each capability has its own input type
  capabilities: readonly Capability<any>[],
  orgId: string,
  proposalId: string,
  edits: Record<string, string>,
  by: string,
): Promise<Decision> {
  const { db } = deps;
  const claimed = await db.withOrg(orgId, async (tx) => {
    if ((await weeklySpend(tx)) >= deps.brainWeeklyCostUsd) return "budget" as const;
    const [row] = await tx.query<Row>(
      `update brain_proposals set status = 'starting', updated_at = now() where id = $1 and status = 'proposed' returning ${COLUMNS}`,
      [proposalId],
    );
    return row ? toProposal(row) : null;
  });
  if (claimed === "budget") return { ok: false, reason: "budget" };
  if (!claimed) return { ok: false, reason: "not-found" };

  const giveBack = (error: string) =>
    db.withOrg(orgId, (tx) =>
      tx.query(`update brain_proposals set status = 'proposed', last_error = $2, updated_at = now() where id = $1 and status = 'starting'`, [
        proposalId,
        error,
      ]),
    );

  const capability = capabilities.find((c) => c.id === claimed.capability);
  const input = { ...claimed.input };
  for (const field of claimed.editable) {
    if (typeof edits[field.name] === "string") input[field.name] = edits[field.name].trim();
  }
  const parsed = capability?.inputSchema.safeParse(input);
  if (!capability || !parsed?.success) {
    await giveBack("The details were not valid. Check them and approve again.");
    return { ok: false, reason: "invalid-input" };
  }

  try {
    const started = await capability.createAndStart(orgId, parsed.data);
    await db.withOrg(orgId, (tx) =>
      tx.query(
        `update brain_proposals set status = 'started', input = $2::text::jsonb, started_entity_id = $3, started_path = $4,
                last_error = null, decided_by = $5, decided_at = now(), updated_at = now()
          where id = $1`,
        [proposalId, JSON.stringify(input), started.id, started.statusPath, by],
      ),
    );
    return { ok: true, path: started.statusPath };
  } catch (err) {
    const refusal = REFUSALS[String((err as Error)?.name)];
    await giveBack(refusal ?? "It could not be started. Try again.");
    return refusal ? { ok: false, reason: "refused", detail: refusal } : { ok: false, reason: "failed" };
  }
}

/** A dismissed proposal is never made again for the same evidence. */
export async function dismissProposal(db: Db, orgId: string, proposalId: string, by: string): Promise<boolean> {
  const rows = await db.withOrg(orgId, (tx) =>
    tx.query(
      `update brain_proposals set status = 'dismissed', decided_by = $2, decided_at = now(), updated_at = now()
        where id = $1 and status = 'proposed' returning id`,
      [proposalId, by],
    ),
  );
  return rows.length > 0;
}
