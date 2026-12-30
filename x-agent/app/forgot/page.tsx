import Link from 'next/link';
import { ActionForm, Submit } from '@/components/form';
import { askReset } from '@/lib/actions';
import { emailReady } from '@/lib/email';
import { env } from '@/lib/env';
export const metadata = { title: 'Set a new password', referrer: 'no-referrer' as const };
export default async function Page() {
  const off = !emailReady() && process.env.NODE_ENV === 'production';
  return (
    <>
      <header className="top"><Link href="/" className="logo">{env.appName}</Link></header>
      <main className="narrow">
        <h1>Set a new password</h1>
        {off ? <p>This server cannot send emails yet. Ask the person who runs it for help.</p> : <>
          <p>Enter your email and we will send you a link.</p>
          <ActionForm action={askReset} className="stack"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="email" required /><div><Submit busy="Sending">Send the link</Submit></div></ActionForm></>}
        <p><Link href="/login">Back to log in</Link></p>
      </main>
    </>
  );
}
