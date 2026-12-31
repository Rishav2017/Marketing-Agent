import type { Db, Tx } from "../../db/client";
import { decrypt, encrypt } from "../../google/crypto";
import type { AdsAccount } from "../../tools/google-ads";
import { revoke, type GoogleAdsOAuthConfig } from "./oauth";

/** The account id a practice connection carries. Never a real Google Ads id (those are digits). */
export const PRACTICE_ACCOUNT = "practice";
export const PRACTICE_ACCOUNT_NAME = "Practice account";

type Choice = Omit<AdsAccount, "loginId"> & { loginId?: string | null };
export type AdsConnection =
  /** Signed in with Google, several accounts to choose from. */
  | { state: "choosing"; choices: Choice[] }
  | { state: "connected"; accountId: string; accountName: string; currency: string; test: boolean; practice: boolean; /** Google stopped accepting the sign-in. */ invalid: boolean; connectedAt: Date };

/** 1234567890 as Google Ads shows it: 123-456-7890. */
export const showAccountId = (id: string) => (/^\d{10}$/.test(id) ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : id);

const setAccount = (tx: Tx, a: AdsAccount) =>
  tx.query(
    `update google_ads_connections
        set customer_id = $1, customer_name = $2, currency = $3, test_account = $4, login_customer_id = $5, choices = '[]', invalid = false, connected_at = now()`,
    [a.id, a.name, a.currency, a.test, a.loginId],
  );

/**
 * After the Google sign-in. One account: it is connected. Several: the person chooses, and the
 * choices are stored without any token. The sign-in itself is kept encrypted either way.
 */
export async function beginConnection(db: Db, key: string, args: { orgId: string; userId: string; refreshToken: string; accounts: AdsAccount[] }): Promise<"connected" | "choose"> {
  if (args.accounts.length === 0) throw new Error("no Google Ads accounts to connect");
  return db.withOrg(args.orgId, async (tx) => {
    await tx.query(
      `insert into google_ads_connections (org_id, refresh_token_enc, choices, connected_by)
       values ($1, $2, $3::text::jsonb, $4)
       on conflict (org_id) do update set
         customer_id = null, customer_name = null, currency = null, test_account = false, login_customer_id = null,
         refresh_token_enc = excluded.refresh_token_enc, choices = excluded.choices, invalid = false,
         connected_by = excluded.connected_by, connected_at = now()`,
      [args.orgId, encrypt(args.refreshToken, key), JSON.stringify(args.accounts), args.userId],
    );
    if (args.accounts.length > 1) return "choose";
    await setAccount(tx, args.accounts[0]);
    return "connected";
  });
}

/** The person picked one of the accounts offered. */
export async function chooseAccount(tx: Tx, accountId: string): Promise<"connected" | "not-found"> {
  const [row] = await tx.query<{ choices: AdsAccount[] }>(`select choices from google_ads_connections where customer_id is null`);
  const account = row?.choices.find((c) => c.id === accountId);
  if (!account) return "not-found";
  await setAccount(tx, { ...account, loginId: account.loginId ?? null });
  return "connected";
}

/** Practice mode: a pretend account, with nothing behind it. */
export async function savePracticeConnection(db: Db, key: string, who: { orgId: string; userId: string }) {
  await beginConnection(db, key, { ...who, refreshToken: "practice", accounts: [{ id: PRACTICE_ACCOUNT, name: PRACTICE_ACCOUNT_NAME, currency: "USD", test: false, loginId: null }] });
}

/** The organisation's connection. Never the sign-in. */
export async function getConnection(tx: Tx): Promise<AdsConnection | null> {
  const [row] = await tx.query<{ customer_id: string | null; customer_name: string | null; currency: string | null; test_account: boolean; choices: Choice[]; invalid: boolean; connected_at: Date }>(
    `select customer_id, customer_name, currency, test_account, choices, invalid, connected_at from google_ads_connections`,
  );
  if (!row) return null;
  if (!row.customer_id) return { state: "choosing", choices: row.choices.map(({ id, name, currency, test }) => ({ id, name, currency, test })) };
  return {
    state: "connected",
    accountId: row.customer_id,
    accountName: row.customer_name ?? "your Google Ads account",
    currency: row.currency ?? "",
    test: row.test_account,
    practice: row.customer_id === PRACTICE_ACCOUNT,
    invalid: row.invalid,
    connectedAt: new Date(row.connected_at),
  };
}

/** Forget the sign-in, and ask Google to forget it too. Campaigns already created stay in Google Ads. */
export async function removeConnection(db: Db, cfg: GoogleAdsOAuthConfig | null, key: string, orgId: string) {
  const sealed = await db.withOrg(orgId, async (tx) => {
    const rows = await tx.query<{ customer_id: string | null; refresh_token_enc: string }>(`delete from google_ads_connections returning customer_id, refresh_token_enc`);
    return rows[0] && rows[0].customer_id !== PRACTICE_ACCOUNT ? rows[0].refresh_token_enc : null;
  });
  if (sealed && cfg) await revoke(cfg, decrypt(sealed, key));
}
