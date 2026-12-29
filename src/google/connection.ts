import type { Db } from "../db/client";
import { decrypt, encrypt } from "./crypto";
import { refreshAccessToken, revoke, type GoogleOAuthConfig } from "./oauth";

export type GoogleSettings = { oauth: GoogleOAuthConfig; encryptionKey: string };

export type ConnectionInfo = { email: string; connectedAt: Date };

/** Store (or replace) an org's Google connection. The refresh token is encrypted before it is written. */
export async function saveConnection(
  db: Db,
  settings: GoogleSettings,
  args: { orgId: string; userId: string; email: string; refreshToken: string; scopes: string[] },
) {
  await db.withOrg(args.orgId, (tx) =>
    tx.query(
      `insert into google_connections (org_id, google_email, refresh_token_enc, scopes, connected_by)
       values ($1, $2, $3, $4, $5)
       on conflict (org_id) do update set
         google_email = excluded.google_email, refresh_token_enc = excluded.refresh_token_enc,
         scopes = excluded.scopes, connected_by = excluded.connected_by, connected_at = now()`,
      [args.orgId, args.email, encrypt(args.refreshToken, settings.encryptionKey), args.scopes.join(" "), args.userId],
    ),
  );
}

export async function getConnection(db: Db, orgId: string): Promise<ConnectionInfo | null> {
  const [row] = await db.withOrg(orgId, (tx) =>
    tx.query<{ google_email: string; connected_at: Date }>(`select google_email, connected_at from google_connections`),
  );
  return row ? { email: row.google_email, connectedAt: row.connected_at } : null;
}

/** A fresh access token for the org's connection, or null if Google is not connected. */
export async function getAccessToken(db: Db, settings: GoogleSettings, orgId: string): Promise<string | null> {
  const [row] = await db.withOrg(orgId, (tx) =>
    tx.query<{ refresh_token_enc: string }>(`select refresh_token_enc from google_connections`),
  );
  if (!row) return null;
  return refreshAccessToken(settings.oauth, decrypt(row.refresh_token_enc, settings.encryptionKey));
}

export async function disconnect(db: Db, settings: GoogleSettings, orgId: string) {
  const rows = await db.withOrg(orgId, (tx) =>
    tx.query<{ refresh_token_enc: string }>(`delete from google_connections returning refresh_token_enc`),
  );
  for (const r of rows) await revoke(settings.oauth, decrypt(r.refresh_token_enc, settings.encryptionKey));
}
