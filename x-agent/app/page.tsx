import Link from 'next/link';
import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth';
import { env } from '@/lib/env';

export default async function Landing({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  if (await currentUser()) redirect('/today');
  const { deleted } = await searchParams;
  return (
    <>
      <header className="top"><b className="logo">{env.appName}</b><Link href="/login">Log in</Link></header>
      <main className="landing">
        {deleted && <p className="msg good" role="status">Your account and all your data are deleted.</p>}
        <section className="hero">
          <div>
            <h1>Good posts about your product, every morning</h1>
            <p>Paste your product link. {env.appName} reads your site, learns how you write and brings you 4 drafts a day for X. You approve the ones you like.</p>
            <Link className="btn big" href="/signup">Start with your link</Link>
          </div>
          <figure>
            <div className="draft"><div className="meta"><span className="kind">story</span><span>Suggested for 9:30 AM</span></div>
              <p className="post">A customer asked for a bigger export button.{'\n\n'}We watched them work instead. They exported the same file every morning.{'\n\n'}So we emailed it to them. The button stayed small.</p>
              <div className="row" aria-hidden="true"><span className="btn">Approve</span><span className="btn quiet">Edit</span><span className="btn quiet">Skip</span></div></div>
            <figcaption>An example draft</figcaption>
          </figure>
        </section>
        <section className="three">
          <div><h2>It uses only real facts</h2><p>Every fact keeps its source. Prices, numbers and names are marked for you to check.</p></div>
          <div><h2>Nothing goes out without you</h2><p>You approve each post. It never replies, likes, follows or sends messages for you.</p></div>
          <div><h2>It learns what works</h2><p>It compares each post with your own average and writes more of what people liked.</p></div>
        </section>
      </main>
    </>
  );
}
