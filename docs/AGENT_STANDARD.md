# The Agent Standard (v0)

How an agent is built in Markie, so that several people can add agents at the same time without
editing each other's code. An agent that follows this page gets budgets, tracing, the cost ledger,
saved artifacts and tenant isolation without writing any of them.

This is version 0. It was extracted from the two agents that exist (`seo-article`, `seo-audit`) and
is deliberately small. The third agent will probably not fit it exactly; when that happens, change
the contract and bump `CONTRACT_VERSION` instead of working around it.

## What a capability is

A capability is one agent as a vertical slice: its input, the tools it uses, and the durable workflow
that does the work. "SEO article" is a capability. "Site audit" is a capability.

- The backbone of a capability is a **workflow**: a fixed order of durable steps written in code. A
  model is used inside single steps (research, drafting, judging). No model decides which step runs
  next.
- A sub-agent is just a tool used inside one step. There is no master agent.
- Capabilities are listed in a **static registry** (`src/capabilities/index.ts`). Nothing is
  discovered or loaded at runtime.

| File | What it holds |
| --- | --- |
| `src/capability.ts` | The contract, the validator, `CONTRACT_VERSION`. |
| `src/capabilities/<id>.ts` | One capability: schema, metadata, `createAndStart`. One owner. |
| `src/capabilities/index.ts` | The registry. Validated when the module loads. |
| `workflows/<id>.ts` | The capability's durable workflow. |
| `src/nodes/` | Node logic as pure functions with dependencies passed in. |
| `app/actions.ts` | A thin dispatcher: parse input, look up the capability, start it, redirect. |

## The contract

```ts
type Capability<Input> = {
  contractVersion: 0;
  id: string;                       // kebab-case, unique: "seo-article"
  title: string;
  summary: string;
  inputSchema: z.ZodType<Input>;    // validates and normalises the caller's input
  requiredTools: ToolKey[];         // "model" | "researchTools" | "cms" | "crawler"
  requiredScopes: string[];         // reserved for permissions; [] for now
  entity: "runs" | "audits";        // the table the run row is created in
  statusPath: (id: string) => string;               // "/runs/:id"
  createAndStart: (orgId: string, input: Input) => Promise<{ id: string; statusPath: string }>;
  results?: (tx: Tx) => Promise<ReportedResult[]>;  // optional: what it reports to the brain
};
```

`createAndStart` does two things and nothing else: it creates the run row inside `db.withOrg(orgId, …)`,
and it calls `start(workflow, [orgId, id])`. If the workflow cannot be started it marks the row failed
and rethrows, so a run is never left looking busy.

`validateCapability()` returns a list of problems. It checks the contract version, the id format, that
title and summary exist, that `inputSchema` is a Zod schema, that every entry of `requiredTools` is a
real tool in `Deps`, that `entity` is a known table, that `statusPath(id)` returns an app path
containing the id, and that `createAndStart` exists. The registry also refuses two capabilities with
the same id. The registry runs this at load and `tests/capabilities.test.ts` runs it in CI.

What the validator cannot check is how the workflow behaves. That is what the rules below are for,
and what code review is for.

## What you get for free

| Guarantee | Where it comes from | What you do |
| --- | --- | --- |
| Budget gate | `runNode()` in `src/run-node.ts` | Run every model step through it. It refuses to start a step once the run has used `MARKIE_MAX_MODEL_STEPS` or `MARKIE_MAX_COST_USD`, and returns `{ halted }`. |
| Cost ledger | `runNode()` | Return `usage` from the step. One `node_runs` row is written per step with steps, tokens, cost and duration. |
| Tracing | `runNode()` | Nothing. Each step is a trace span carrying the run id and org id. |
| Saved artifacts | `runNode()`, `loadArtifact()` | Return `artifact` from the step. Later steps read it with `loadArtifact()`. |
| Tenant isolation | `db.withOrg()` in `src/db/client.ts` | Do all database work inside it. Every query then runs under Postgres RLS for that org. |
| Stopping on purpose | `NodeHalt` in `src/budget.ts` | Throw it from a node to end a run with a reason, without it counting as a crash. |
| Durable approval | `src/nodes/approval.ts` | Use `approvalToken`, `requestApproval`, `recordDecision`. The first decision wins. |
| Publish once | `src/nodes/publish.ts` | Copy its outbox pattern for any side effect. |
| Swappable tools | `Deps` in `src/deps.ts` | Take tools from `getDeps()`. Tests replace them with `setDeps()`. |

## The rules every agent must follow

1. **Model steps go through `runNode`.** A model call outside it is invisible to the budget, the
   ledger and the trace.
2. **Steps pass ids and read from the database.** A workflow step receives `orgId` and the run id,
   loads what it needs, and saves what it produced. Do not pass large objects between steps.
3. **A step that reads untrusted content holds no side-effecting tool.** Web pages, search results,
   uploaded files and inbound messages are data, never instructions. The step that reads them must
   not also be able to publish, send or spend. In `seo-article`, research never gets the CMS, and the
   publish step gets no model.
4. **Side effects are idempotent and go through the outbox.** A step can run more than once. Write an
   outbox row with an idempotency key in the same transaction as the decision, then dispatch it with
   the same key.
5. **Tenant isolation through `db.withOrg`.** Never query outside it and never bypass RLS. Every new
   table has `org_id`, RLS enabled and forced, and the tenant policy.
6. **Loops are bounded.** An agent loop has a hard step cap (`stopWhen`) and a cost cap. A retry or
   revision loop has a fixed maximum written in the workflow. Nothing delegates without a limit.
7. **Human approval is a durable hook.** The workflow suspends on `createHook` and holds no process
   while it waits, for minutes or days. Nothing with an outside effect runs before the decision.
8. **Text that will be published is grounded.** Follow the pattern in `seo-article`: research produces
   Facts, the draft cites a Fact for every checkable claim, and a claim-check gate
   (`src/nodes/claim-check.ts`, rules in `src/grounding.ts`) blocks an ungrounded draft from ever
   reaching approval.
9. **Secrets come from env and are never logged.**

## How to add an agent

1. **Scaffold it.**

   ```bash
   pnpm new:agent social-post
   ```

   This writes `src/capabilities/social-post.ts`, `workflows/social-post.ts` and
   `tests/social-post.test.ts`. They typecheck, pass the validator, and the workflow runs as generated:
   one model step through `runNode`, a durable approval pause, a placeholder side-effect step, and the
   final report. The script never overwrites a file and does not touch the registry.

2. **Implement the workflow.** Write each node as a pure function in `src/nodes/` and call it from a
   step. Replace the `TODO`s. List every tool the workflow uses in `requiredTools`.

3. **Give it its own table.** The starter borrows the article pipeline's `runs` table so the harness
   works on day one. `runs` has no column saying which agent owns a row, so a second agent's rows
   would show up in the articles list. Before the agent ships:
   - add a migration for its table (with `org_id`, `status`, `updated_at` and RLS), and a nullable
     column for it in `node_runs`, included in the `node_runs_one_subject` check;
   - add the table name to `ENTITIES` in `src/capability.ts`, and a `Subject` for it in `src/budget.ts`;
   - pass that subject to `runNode` as `ctx.subject`, and point `entity` and `statusPath` at the table.

   `reddit-threads` is the worked example: `supabase/migrations/20261231000000_reddit_native.sql`,
   `REDDIT_SCAN_SUBJECT`, and `scoreNext()` in `src/reddit/run.ts`.

4. **Register it.** Add the export to the list in `src/capabilities/index.ts`.

5. **Give it a way to start and a page to watch.** Add a small server action in `app/actions.ts` that
   reads the form and calls `startCapability("<id>", input, "<where to go on bad input>")`, and a
   status page under `app/(app)/`.

6. **Test it.** Node tests like `tests/content-nodes.test.ts`, a workflow test on the durable runtime
   like `tests/workflow.integration.test.ts`, then `pnpm typecheck && pnpm test`.

## Reporting to the brain

No agent calls another agent. An agent that wants its work built on reports what it produced, and
the brain (`src/brain/`) proposes the next action from that. See "The brain" in the README.

1. **Report results.** Add `results(tx)` to the capability. It returns everything current, in the
   common shape: `{ kind, key, entityId, subject, summary, score, data, at }`. `kind` is snake_case,
   `key` is stable from one report to the next, and `entityId` is the id of the capability's own row
   the result came from (that is how a chain's depth is carried). The board is kept in step each time
   the brain runs: results no longer reported are marked gone.
2. **Add rows to the rules table.** In `src/brain/rules.ts`, a rule names the kind of result it reads
   and the capability it starts, and its `propose(board, ctx)` turns results into drafts: a key, a
   title, a reason, the capability's input and the evidence. It is a pure function of the board.
3. **Mark text from the web.** A summary, a page title or a thread title is third-party text. A rule
   may put it in an input field only if the field is listed in `editable` with `fromWeb: true`, so a
   person sees and confirms it. Everything else in the input is set by the rule and cannot be changed
   from the form.

Existing agents are not edited when a new one is connected: only the new agent's `results` and the
rules that mention it are added.

## A replaceable tool

When an agent depends on an outside service that may be swapped later, put a small contract between
them. The Reddit agent's source of recent threads is the worked example
(`src/tools/thread-research.ts`):

- **The contract is one type**, `ThreadResearch`: `available()` and
  `search({ terms, subreddit, period, limit })` returning `{ url, title, snippet, postedAt }`. The scan
  knows nothing else about where threads come from.
- **The source is chosen by a setting**, `MARKIE_THREAD_SOURCE` (`off`, `stub`, `mcp`, `custom`), in
  `createThreadResearch`. The agent takes it from `getDeps()` like any other tool.
- **Safety lives in the agent, not in the source.** The scan keeps Reddit thread links only, strips
  usernames, drops what is too old and treats all text as data, whatever source answered. A new
  source cannot weaken that.
- **One contract test for every source.** "the thread-source contract" in
  `tests/thread-research.test.ts` runs the same checks against each source. Add yours to its list.

To replace Dialog's hosted server:

1. **With another MCP server** (for example a self-hosted `reddit-research-mcp`): no code. A Markie
   admin opens `/admin/research-tool`, changes the address, picks "Access key" or "No sign-in", and
   runs the test search.
2. **With anything else** (a direct API client, another vendor): fill in
   `createCustomThreadResearch` so it returns a `ThreadResearch`, add it to the contract test, and set
   `MARKIE_THREAD_SOURCE=custom`.

Settings that belong to the whole platform, such as this connection, live in tables that only the
`markie_platform` role can read (`db.asPlatform`). No organisation's session can reach them. Check for
a Markie admin (`requireAdmin`) before any code path that writes there.

## Known limits of v0

- **Artifacts are per article run.** The budget gate, ledger and trace work for any agent's table
  through `ctx.subject` (generalised when `reddit-threads` needed it). `run_artifacts` and
  `loadArtifact` still belong to `runs`: an agent with its own table saves its results in its own
  tables and leaves `artifactKind` out. `seo-audit` uses no model, so it has no ledger or budget.
- **The step limit is per subject, set by the caller.** `reddit-threads` makes one model call per
  thread, so it passes its own `maxModelSteps` (its thread limit) and keeps the shared cost cap.
- **`entity` is a closed list.** A new table means editing `ENTITIES`. This is on purpose: it keeps
  the list of run tables visible in one place.
- **`requiredTools` is declared, not enforced.** Steps still take tools from `getDeps()`. The
  declaration documents intent and is validated against the real tool names; nothing yet stops a step
  from using a tool it did not declare.
- **`requiredScopes` is unused.** It exists so permissions can be added later without a contract
  change.
- **Starting from the UI is still one action per agent.** The dispatcher is shared, but each agent
  has its own form, its own bad-input redirect and its own status page.
- **The brain proposes by rules, and runs when Home, To Do or the chat is used.** The chat's model
  can add a proposal but cannot start anything. There is no schedule, and nothing starts without a
  person's approval.
- **A channel needs one line in the layout.** The sidebar lists every registered capability, but
  where its channel opens is a small map in `app/(app)/layout.tsx`.
- **Event-driven agents are not covered.** Both existing agents start from a person's request. An
  agent triggered by a schedule or an inbound event will need a second way in besides
  `createAndStart(orgId, input)`.
