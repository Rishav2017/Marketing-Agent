import { SCHEMA } from './schema';

export type Q = <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;
type Db = { q: Q; tx: <T>(fn: (q: Q) => Promise<T>) => Promise<T> };

async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = (await import('pg')).default;
    const pool = new Pool({ connectionString: url, max: 5 });
    pool.on('error', e => console.error('[db]', e.message));
    const c = await pool.connect();
    try {
      // The lock lasts until commit, so it also works behind a transaction pooler.
      await c.query('begin; select pg_advisory_xact_lock(724001);' + SCHEMA + 'commit;');
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
    return {
      q: async (s, p) => (await pool.query(s, p as any[])).rows,
      tx: async fn => {
        const c = await pool.connect();
        try {
          await c.query('begin');
          const out = await fn(async (s, p) => (await c.query(s, p as any[])).rows as any);
          await c.query('commit');
          return out;
        } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
      },
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const dir = process.env.PGLITE_DIR || '.data/pg';
  if (!dir.startsWith('memory://')) (await import('node:fs')).mkdirSync(dir, { recursive: true });
  const pg = await PGlite.create(dir);
  await pg.exec(SCHEMA);
  return {
    q: async (s, p) => (await pg.query(s, p as any[])).rows as any,
    tx: fn => pg.transaction(t => fn(async (s, p) => (await t.query(s, p as any[])).rows as any)) as any,
  };
}

const g = globalThis as unknown as { __db?: Promise<Db> };
export function db() {
  g.__db ??= open().catch(e => { g.__db = undefined; throw e; });
  return g.__db;
}
export const q: Q = async (s, p) => (await db()).q(s, p);
export const tx = async <T>(fn: (q: Q) => Promise<T>) => (await db()).tx(fn);
