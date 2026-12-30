import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ActionForm, Submit } from '@/components/form';

import { logIn } from '@/lib/actions';
import { currentUser } from '@/lib/auth';
import { env } from '@/lib/env';
export const metadata = { title: 'Log in' };
export default async function Page() {
  if (await currentUser()) redirect('/today');
  return (
    <>
      <header className="top"><Link href="/" className="logo">{env.appName}</Link></header>
      <main className="narrow">
        <h1>Log in</h1>
        <ActionForm action={logIn} className="stack">
          <label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="email" required />
          <label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required />
          
          <div><Submit busy="One moment">Log in</Submit></div>
        </ActionForm>
        <p><Link href="/forgot">I forgot my password</Link></p>
        <p>New here? <Link href="/signup">Create an account</Link></p>
      </main>
    </>
  );
}
