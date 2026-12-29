import postgres from "postgres";

export type Tx = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

export type Db = {
  /**
   * Run `fn` in one transaction as the RLS-bound app role, scoped to `orgId`.
   * Pass null only for the pre-login lookup of a user's org.
   */
  withOrg<T>(orgId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T>;
};

export const APP_ROLE = "markie_app";

export async function scope(tx: Tx, orgId: string | null) {
  await tx.query(`set local role ${APP_ROLE}`);
  await tx.query("select set_config('app.org_id', $1, true)", [orgId ?? ""]);
}

export function createPostgresDb(url: string): Db {
  const sql = postgres(url, { max: 5, onnotice: () => {} });
  return {
    withOrg(orgId, fn) {
      return sql.begin(async (t) => {
        const tx: Tx = {
          query: (text, params = []) => t.unsafe(text, params as never[]) as never,
        };
        await scope(tx, orgId);
        return fn(tx);
      }) as never;
    },
  };
}
