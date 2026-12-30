import Link from 'next/link';
import { ActionForm, Submit } from '@/components/form';
import { confirmEmail } from '@/lib/actions';
import { env } from '@/lib/env';
export const metadata = { title: 'Confirm your email', referrer: 'no-referrer' as const };
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token = '' } = await searchParams;
  return (
    <>
      <header className="top"><Link href="/" className="logo">{env.appName}</Link></header>
      <main className="narrow">
        <h1>Confirm your email</h1>
        <ActionForm action={confirmEmail} className="stack"><input type="hidden" name="token" value={token} /><p>One click and you will get an email when your drafts are ready.</p><div><Submit busy="Confirming">Yes, this is my email</Submit></div></ActionForm>
        <p><Link href="/today">Open the app</Link></p>
      </main>
    </>
  );
}
