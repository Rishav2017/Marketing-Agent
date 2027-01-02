import { describe, expect, it } from "vitest";
import type { Db } from "@/src/db/client";
import { renderMarkdown } from "@/src/nodes/draft";
import { loadSupportLink, withSupportLink } from "@/src/nodes/support-link";
import { Draft, type Block } from "@/src/schemas";
import { createTestDb, ORG, OTHER_ORG } from "./helpers";

const blocks: Block[] = [
  { kind: "h2", text: "Pricing", claims: [] },
  { kind: "p", text: "Plans differ by seats.", claims: [] },
  { kind: "h2", text: "Next", claims: [] },
];
const draft = (): Draft => ({ title: "AI app builder pricing", slug: "pricing", metaDescription: "m".repeat(60), bodyMarkdown: renderMarkdown(blocks), blocks });

async function run(db: Db, opts: { orgId?: string; topic?: string; status?: string; source?: unknown; url?: string | null } = {}) {
  const orgId = opts.orgId ?? ORG;
  return db.withOrg(orgId, async (tx) => {
    const [r] = await tx.query<{ id: string }>(`insert into runs (org_id, topic, keyword, status, source) values ($1, $2, 'kw one', $3, $4::text::jsonb) returning id`, [
      orgId,
      opts.topic ?? "How to pick an AI app builder",
      opts.status ?? "published",
      opts.source ? JSON.stringify(opts.source) : null,
    ]);
    if (opts.url) {
      const [o] = await tx.query<{ id: string }>(`insert into outbox (org_id, run_id, kind, idempotency_key, payload) values ($1, $2, 'cms.publish', $3, '{}') returning id`, [orgId, r.id, `k-${r.id}`]);
      await tx.query(`insert into publications (org_id, run_id, outbox_id, external_id, url) values ($1, $2, $3, 'ext', $4)`, [orgId, r.id, o.id, opts.url]);
    }
    return r.id;
  });
}
const supporting = (db: Db, target: string, orgId = ORG) => run(db, { orgId, status: "queued", topic: "Pricing", source: { kind: "supporting_article", runId: target, keyword: "ai app builder" } });
const link = (db: Db, runId: string, orgId = ORG) => db.withOrg(orgId, (tx) => loadSupportLink(tx, runId));

describe("the link line", () => {
  it("is one line after the body, leaves the blocks alone, and is never added twice", () => {
    const target = { runId: crypto.randomUUID(), url: "https://acme.com/blog/ai-app-builder", title: "How to pick an AI app builder" };
    const once = withSupportLink(draft(), target);
    expect(once.bodyMarkdown).toBe(`${renderMarkdown(blocks)}\n\nRelated reading: [How to pick an AI app builder](https://acme.com/blog/ai-app-builder)`);
    expect(once.blocks).toEqual(blocks);
    expect(once.supports).toEqual(target);
    expect(Draft.parse(once)).toEqual(once);
    // A revision or a retried step applies it again: still one line.
    expect(withSupportLink(once, target)).toEqual(once);
    expect(once.bodyMarkdown.match(/Related reading:/g)).toHaveLength(1);
    // No link: the body is exactly the blocks.
    expect(withSupportLink(once, null)).toEqual(draft());
    expect(withSupportLink(draft(), null)).toEqual(draft());
  });
});

describe("which article is linked", () => {
  it("links a supporting article to the published article it supports", async () => {
    const { db } = await createTestDb();
    const target = await run(db, { url: "https://acme.com/blog/ai-app-builder" });
    expect(await link(db, await supporting(db, target))).toEqual({ runId: target, url: "https://acme.com/blog/ai-app-builder", title: "How to pick an AI app builder" });
  });

  it("adds no link for an ordinary article, an audit-started one, or one whose target is not live", async () => {
    const { db } = await createTestDb();
    expect(await link(db, await run(db, { status: "queued" }))).toBeNull();
    const audit = { kind: "audit_finding", auditId: crypto.randomUUID(), issueCode: "thin-content", url: "https://acme.com/x" };
    expect(await link(db, await run(db, { status: "queued", source: audit }))).toBeNull();
    // The target was never published, or was published and is no longer marked so.
    expect(await link(db, await supporting(db, await run(db, { status: "awaiting_approval" })))).toBeNull();
    expect(await link(db, await supporting(db, await run(db, { status: "failed", url: "https://acme.com/blog/x" })))).toBeNull();
    // A target that does not exist, and a run pointing at itself.
    expect(await link(db, await supporting(db, crypto.randomUUID()))).toBeNull();
    const self = await run(db, { url: "https://acme.com/blog/self" });
    await db.withOrg(ORG, (tx) => tx.query(`update runs set source = $2::text::jsonb where id = $1`, [self, JSON.stringify({ kind: "supporting_article", runId: self, keyword: "kw" })]));
    expect(await link(db, self)).toBeNull();
  });

  it("never links to another organisation's article", async () => {
    const { db } = await createTestDb();
    const theirs = await run(db, { orgId: OTHER_ORG, url: "https://other.com/blog/secret" });
    expect(await link(db, await supporting(db, theirs))).toBeNull();
  });

  it("refuses an address that is not a web address and keeps the title from breaking the link", async () => {
    const { db } = await createTestDb();
    expect(await link(db, await supporting(db, await run(db, { url: "javascript:alert(1)" })))).toBeNull();
    expect(await link(db, await supporting(db, await run(db, { url: "not an address" })))).toBeNull();
    const odd = await run(db, { topic: "Guide](https://evil.example) [to *apps*", url: "https://acme.com/blog/a (draft)" });
    const found = (await link(db, await supporting(db, odd)))!;
    expect(found.title).toBe("Guide https://evil.example to apps");
    expect(found.url).toBe("https://acme.com/blog/a%20%28draft%29");
    const line = withSupportLink(draft(), found).bodyMarkdown.split("\n").at(-1)!;
    expect(line).toBe("Related reading: [Guide https://evil.example to apps](https://acme.com/blog/a%20%28draft%29)");
  });
});
