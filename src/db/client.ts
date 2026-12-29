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
  /**
   * Run `fn` in one transaction as the platform role, which can read platform tables
   * (settings shared by every org) and no organisation's data. Never pass it anything
   * that came from a request without checking the caller is a Markie admin first.
   */
  asPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
};

export const APP_ROLE = "markie_app";
export const PLATFORM_ROLE = "markie_platform";

export async function scope(tx: Tx, orgId: string | null) {
  await tx.query(`set local role ${APP_ROLE}`);
  await tx.query("select set_config('app.org_id', $1, true)", [orgId ?? ""]);
}

export async function platformScope(tx: Tx) {
  await tx.query(`set local role ${PLATFORM_ROLE}`);
  await tx.query("select set_config('app.org_id', '', true)");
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
    asPlatform(fn) {
      return sql.begin(async (t) => {
        const tx: Tx = {
          query: (text, params = []) => t.unsafe(text, params as never[]) as never,
        };
        await platformScope(tx);
        return fn(tx);
      }) as never;
    },
  };
}
