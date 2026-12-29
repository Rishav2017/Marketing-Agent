import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PublishPayload, PublishResult } from "../schemas";

/**
 * The publish side effect. Only the publish node imports this. The CMS must
 * treat `idempotencyKey` as "same key, same post": a repeat returns the
 * original result instead of creating a second post.
 */
export type Cms = {
  publish(payload: PublishPayload, opts: { idempotencyKey: string }): Promise<PublishResult>;
};

/** Stub CMS: one JSON file per idempotency key, or in memory when no dir is given. */
export function createStubCms(dir?: string): Cms & { publishCalls: number; posts: Map<string, PublishResult> } {
  const posts = new Map<string, PublishResult>();
  const fileFor = (key: string) => path.join(dir!, `${key.replace(/[^a-zA-Z0-9_.-]/g, "_")}.json`);
  const cms = {
    publishCalls: 0,
    posts,
    async publish(payload: PublishPayload, { idempotencyKey }: { idempotencyKey: string }) {
      cms.publishCalls++;
      const existing = posts.get(idempotencyKey);
      if (existing) return existing;
      if (dir) {
        try {
          const saved = JSON.parse(await readFile(fileFor(idempotencyKey), "utf8"));
          return PublishResult.parse(saved.result);
        } catch {
          // not published yet
        }
      }
      const result = PublishResult.parse({
        externalId: `stub_${crypto.randomUUID()}`,
        url: `https://stub-cms.example/posts/${payload.slug}`,
      });
      posts.set(idempotencyKey, result);
      if (dir) {
        await mkdir(dir, { recursive: true });
        await writeFile(fileFor(idempotencyKey), JSON.stringify({ result, payload }, null, 2));
      }
      return result;
    },
  };
  return cms;
}
