import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ActionForm, Submit } from '@/components/form';
import { TzField } from '@/components/misc';
import { signUp } from '@/lib/actions';
import { currentUser } from '@/lib/auth';
import { env } from '@/lib/env';
export const metadata = { title: 'Create your account' };
export default async function Page() {
  if (await currentUser()) redirect('/today');
  return (
    <>
      <header className="top"><Link href="/" className="logo">{env.appName}</Link></header>
      <main className="narrow">
        <h1>Create your account</h1>
        <ActionForm action={signUp} className="stack">
          <label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="email" required />
          <label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="new-password" required />
          <small className="hint">At least 10 characters.</small><TzField />
          <div><Submit busy="One moment">Create your account</Submit></div>
        </ActionForm>
        <p>Already have an account? <Link href="/login">Log in</Link></p>
      </main>
    </>
  );
}
