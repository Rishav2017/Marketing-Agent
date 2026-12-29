import type { Db, Tx } from "../db/client";
import { decrypt, encrypt } from "../google/crypto";
import type { Fetch } from "./http";
import { isEnding, refresh, type PendingSignIn, type ToolAccess } from "./signin";

/**
 * The one research-tool connection of this Markie, shared by every organisation.
 * It lives in a platform table that no organisation's session can read, and the
 * tokens in it are encrypted. Only code that has checked for a Markie admin, and
 * the scan's own search, may come here.
 */

export const DEFAULT_ADDRESS = "https://mcp.dialog.tools/mcp";
export type AuthKind = "none" | "key" | "oauth";

export type Connection = {
  address: string;
  auth: AuthKind;
  status: "connected" | "needs_sign_in";
  lastError: string | null;
  updatedBy: string | null;
  updatedAt: Date;
  access: ToolAccess | null;
  pending: PendingSignIn | null;
};

type Row = {
  address: string;
  auth: AuthKind;
  status: Connection["status"];
  last_error: string | null;
  updated_by: string | null;
  updated_at: Date;
  access_enc: string | null;
  pending_enc: string | null;
};

const open = <T>(sealed: string | null, key: string): T | null => {
  if (!sealed) return null;
  try {
    return JSON.parse(decrypt(sealed, key)) as T;
  } catch {
    return null; // Sealed with another key: as good as not signed in.
  }
};
const seal = (value: unknown, key: string) => (value ? encrypt(JSON.stringify(value), key) : null);

async function read(tx: Tx, key: string, lock = false): Promise<Connection | null> {
  const [row] = await tx.query<Row>(
    `select address, auth, status, last_error, updated_by, updated_at, access_enc, pending_enc
       from research_tool${lock ? " for update" : ""}`,
  );
  if (!row) return null;
  return {
    address: row.address,
    auth: row.auth,
    status: row.status,
    lastError: row.last_error,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
    access: open<ToolAccess>(row.access_enc, key),
    pending: open<PendingSignIn>(row.pending_enc, key),
  };
}

export const loadConnection = (db: Db, key: string) => db.asPlatform((tx) => read(tx, key));

/** Sets or replaces the tool. A new address or kind of sign-in forgets the old tokens. */
export async function saveTool(
  db: Db,
  key: string,
  tool: { address: string; auth: AuthKind; accessKey?: string; by: string },
) {
  const access: ToolAccess | null = tool.auth === "key" && tool.accessKey ? { token: tool.accessKey } : null;
  const status = tool.auth === "oauth" || (tool.auth === "key" && !access) ? "needs_sign_in" : "connected";
  await db.asPlatform((tx) =>
    tx.query(
      `insert into research_tool (address, auth, access_enc, pending_enc, status, last_error, updated_by)
       values ($1, $2, $3, null, $4, null, $5)
       on conflict (id) do update set
         address = excluded.address, auth = excluded.auth, access_enc = excluded.access_enc, pending_enc = null,
         status = excluded.status, last_error = null, updated_by = excluded.updated_by, updated_at = now()`,
      [tool.address, tool.auth, seal(access, key), status, tool.by],
    ),
  );
}

export const removeTool = (db: Db) => db.asPlatform((tx) => tx.query(`delete from research_tool`));

export const savePending = (db: Db, key: string, pending: PendingSignIn | null) =>
  db.asPlatform((tx) => tx.query(`update research_tool set pending_enc = $1, updated_at = now()`, [seal(pending, key)]));

export const saveAccess = (db: Db, key: string, access: ToolAccess, by: string) =>
  db.asPlatform((tx) =>
    tx.query(
      `update research_tool set access_enc = $1, pending_enc = null, status = 'connected', last_error = null,
              updated_by = $2, updated_at = now()`,
      [seal(access, key), by],
    ),
  );

/** Records a failure for admins to read. `signInAgain` also stops scans from trying. */
export const recordFailure = (db: Db, message: string, signInAgain: boolean) =>
  db.asPlatform((tx) =>
    tx.query(
      `update research_tool set last_error = $1, status = case when $2 then 'needs_sign_in' else status end, updated_at = now()`,
      [message.slice(0, 300), signInAgain],
    ),
  );

export const recordSuccess = (db: Db) =>
  db.asPlatform((tx) => tx.query(`update research_tool set last_error = null where last_error is not null`));

/**
 * The token to call the tool with, refreshed first if it is about to end. The row is
 * locked while refreshing, so two scans never spend the same refresh token.
 * Null means "call without a token". Throws SignInFailed when an admin must sign in again.
 */
export async function tokenFor(db: Db, key: string, opts: { force?: boolean; fetch?: Fetch } = {}): Promise<string | null> {
  return db.asPlatform(async (tx) => {
    const connection = await read(tx, key, true);
    if (!connection || connection.auth === "none") return null;
    const access = connection.access;
    if (!access?.token) return null;
    if (connection.auth !== "oauth" || !(opts.force || isEnding(access))) return access.token;
    const renewed = await refresh(access, opts.fetch);
    await tx.query(`update research_tool set access_enc = $1, updated_at = now()`, [seal(renewed, key)]);
    return renewed.token;
  });
}
