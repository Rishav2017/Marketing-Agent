import Link from 'next/link';
import { ActionForm, Submit } from '@/components/form';
import { resetPassword } from '@/lib/actions';
import { env } from '@/lib/env';
export const metadata = { title: 'Choose a new password', referrer: 'no-referrer' as const };
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = '' } = await searchParams;
  return (
    <>
      <header className="top"><Link href="/" className="logo">{env.appName}</Link></header>
      <main className="narrow">
        <h1>Choose a new password</h1>
        <ActionForm action={resetPassword} className="stack"><input type="hidden" name="token" value={token} /><label htmlFor="password">New password</label><input id="password" name="password" type="password" autoComplete="new-password" required /><small className="hint">At least 10 characters. This logs you out everywhere else.</small><div><Submit busy="Saving">Save and log in</Submit></div></ActionForm>
        <p><Link href="/forgot">Send me a new link</Link></p>
      </main>
    </>
  );
}
