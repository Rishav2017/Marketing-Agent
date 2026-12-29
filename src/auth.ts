import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDeps } from "./deps";
import { env } from "./env";

export async function supabaseServer() {
  const store = await cookies();
  const e = env();
  return createServerClient(e.SUPABASE_URL, e.SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          // Server components cannot write cookies; actions and routes can.
        }
      },
    },
  });
}

export type Session = { userId: string; email: string; orgId: string };

/** Signed-in user and their org, or a redirect to /login. Every page and action starts here. */
export async function requireSession(): Promise<Session> {
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");

  const [row] = await getDeps().db.withOrg(null, (tx) =>
    tx.query<{ org_id: string | null }>(`select org_for_user($1) as org_id`, [data.user.id]),
  );
  if (!row?.org_id) redirect("/login?error=no-org");
  return { userId: data.user.id, email: data.user.email ?? data.user.id, orgId: row.org_id };
}
