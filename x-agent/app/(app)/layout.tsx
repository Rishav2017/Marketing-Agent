import Link from 'next/link';
import type { ReactNode } from 'react';
import { Nav } from '@/components/misc';
import { requireUser, xState } from '@/lib/auth';
import { env } from '@/lib/env';
export default async function AppLayout({ children }: { children: ReactNode }) {
  const u = await requireUser(), x = await xState(u.id);
  return (
    <div className="shell">
      <aside><Link href="/today" className="logo">{env.appName}</Link><Nav /></aside>
      <main>
        {x?.status === 'reconnect' && <p className="msg warn" role="alert">X signed us out, so approved posts are on hold. <a href="/api/x/connect">Connect X again</a></p>}
        {children}
      </main>
    </div>
  );
}
