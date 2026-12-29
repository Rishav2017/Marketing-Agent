// Creates the one local user and adds them to the seeded org.
// Usage: pnpm seed:user [email] [password]  (defaults: SEED_USER_EMAIL / SEED_USER_PASSWORD)
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

const [email = process.env.SEED_USER_EMAIL, password = process.env.SEED_USER_PASSWORD] = process.argv.slice(2);
if (!email || !password) {
  console.error("Usage: pnpm seed:user [email] [password], or set SEED_USER_EMAIL and SEED_USER_PASSWORD");
  process.exit(1);
}
const ORG = "00000000-0000-0000-0000-000000000001";

const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});
// Create the user, or reset the password if the email already exists, so
// the login always matches what is in .env.local.
let userId;
let action = "Created";
const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (!created.error) {
  userId = created.data.user.id;
} else {
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const existing = list?.users.find((u) => u.email === email);
  if (!existing) {
    console.error(`Could not create user: ${created.error.message}`);
    process.exit(1);
  }
  const updated = await admin.auth.admin.updateUserById(existing.id, { password });
  if (updated.error) {
    console.error(`Could not update password: ${updated.error.message}`);
    process.exit(1);
  }
  userId = existing.id;
  action = "Updated password for";
}

const sql = postgres(process.env.DATABASE_URL, { onnotice: () => {} });
await sql.begin(async (tx) => {
  await tx`select set_config('app.org_id', ${ORG}, true)`;
  await tx`set local role markie_app`;
  await tx`insert into memberships (org_id, user_id) values (${ORG}, ${userId}) on conflict do nothing`;
});
await sql.end();
console.log(`${action} ${email} in the default org.`);
