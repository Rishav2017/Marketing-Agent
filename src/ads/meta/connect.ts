import type { Db, Tx } from "../../db/client";
import { encrypt } from "../../google/crypto";
import type { MetaAdAccount, MetaPage } from "../../tools/meta-ads";

/** The account id a practice connection carries. Never a real Meta id (those are digits). */
export const PRACTICE_ACCOUNT = "practice";

export type MetaConnection =
  /** Signed in with Facebook, with an ad account or a Page still to choose. */
  | { state: "choosing"; accounts: MetaAdAccount[]; pages: MetaPage[] }
  | { state: "connected"; accountId: string; accountName: string; currency: string; pageId: string; pageName: string; practice: boolean; /** Meta stopped accepting the sign-in. */ invalid: boolean; connectedAt: Date };

const setAssets = (tx: Tx, a: MetaAdAccount, p: MetaPage) =>
  tx.query(
    `update meta_ads_connections
        set account_id = $1, account_name = $2, currency = $3, page_id = $4, page_name = $5, accounts = '[]', pages = '[]', invalid = false, connected_at = now()`,
    [a.id, a.name, a.currency, p.id, p.name],
  );

/**
 * After the Facebook sign-in. One ad account and one Page: connected. Otherwise the person
 * chooses, and the choices are stored without any token. The sign-in is kept encrypted either way.
 */
export async function beginConnection(db: Db, key: string, args: { orgId: string; userId: string; token: string; accounts: MetaAdAccount[]; pages: MetaPage[] }): Promise<"connected" | "choose"> {
  if (args.accounts.length === 0 || args.pages.length === 0) throw new Error("an ad account and a Page are both needed");
  return db.withOrg(args.orgId, async (tx) => {
    await tx.query(
      `insert into meta_ads_connections (org_id, token_enc, accounts, pages, connected_by)
       values ($1, $2, $3::text::jsonb, $4::text::jsonb, $5)
       on conflict (org_id) do update set
         account_id = null, account_name = null, currency = null, page_id = null, page_name = null,
         token_enc = excluded.token_enc, accounts = excluded.accounts, pages = excluded.pages, invalid = false,
         connected_by = excluded.connected_by, connected_at = now()`,
      [args.orgId, encrypt(args.token, key), JSON.stringify(args.accounts), JSON.stringify(args.pages), args.userId],
    );
    if (args.accounts.length > 1 || args.pages.length > 1) return "choose";
    await setAssets(tx, args.accounts[0], args.pages[0]);
    return "connected";
  });
}

/** The person picked an ad account and a Page from those offered. */
export async function chooseAssets(tx: Tx, accountId: string, pageId: string): Promise<"connected" | "not-found"> {
  const [row] = await tx.query<{ accounts: MetaAdAccount[]; pages: MetaPage[] }>(`select accounts, pages from meta_ads_connections where account_id is null`);
  const account = row?.accounts.find((a) => a.id === accountId);
  const page = row?.pages.find((p) => p.id === pageId);
  if (!account || !page) return "not-found";
  await setAssets(tx, account, page);
  return "connected";
}

/** Practice mode: a pretend ad account and Page, with nothing behind them. */
export async function savePracticeConnection(db: Db, key: string, who: { orgId: string; userId: string }) {
  await beginConnection(db, key, { ...who, token: "practice", accounts: [{ id: PRACTICE_ACCOUNT, name: "Practice ad account", currency: "USD" }], pages: [{ id: PRACTICE_ACCOUNT, name: "Practice Page" }] });
}

/** The organisation's connection. Never the sign-in. */
export async function getConnection(tx: Tx): Promise<MetaConnection | null> {
  const [row] = await tx.query<{ account_id: string | null; account_name: string | null; currency: string | null; page_id: string | null; page_name: string | null; accounts: MetaAdAccount[]; pages: MetaPage[]; invalid: boolean; connected_at: Date }>(
    `select account_id, account_name, currency, page_id, page_name, accounts, pages, invalid, connected_at from meta_ads_connections`,
  );
  if (!row) return null;
  if (!row.account_id || !row.page_id) return { state: "choosing", accounts: row.accounts, pages: row.pages };
  return {
    state: "connected",
    accountId: row.account_id,
    accountName: row.account_name ?? "your ad account",
    currency: row.currency ?? "",
    pageId: row.page_id,
    pageName: row.page_name ?? "your Facebook Page",
    practice: row.account_id === PRACTICE_ACCOUNT,
    invalid: row.invalid,
    connectedAt: new Date(row.connected_at),
  };
}

/** Forget the sign-in. Campaigns already created stay in Meta; the person can also remove Markie in their Facebook settings. */
export async function removeConnection(tx: Tx) {
  await tx.query(`delete from meta_ads_connections`);
}
