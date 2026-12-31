import Link from "next/link";
import { setOrgTimeZone } from "@/app/actions";
import { PageHeader } from "@/app/ui";
import { requireSession } from "@/src/auth";
import { getDeps } from "@/src/deps";
import { KIND_LABELS, loadCalendar, type CalendarKind } from "@/src/schedule/calendar";
import { formatWhen, getTimeZone, timeZones } from "@/src/schedule/posts";
import { CalendarView } from "./calendar-view";

export const metadata = { title: "Calendar" };

/** How far back and ahead the calendar reaches from today. */
const BACK_DAYS = 62;
const AHEAD_DAYS = 62;

const NOTES: Record<string, string> = { timezone: "Time zone saved. Times already set keep their moment; they are shown on the new clock." };
const ERRORS: Record<string, string> = { timezone: "That is not a time zone Markie knows." };

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ done?: string; error?: string }> }) {
  const { orgId } = await requireSession();
  const params = await searchParams;
  const now = new Date();
  const d = await getDeps().db.withOrg(orgId, async (tx) => ({
    timeZone: await getTimeZone(tx),
    items: await loadCalendar(tx, new Date(now.getTime() - BACK_DAYS * 86_400_000), new Date(now.getTime() + AHEAD_DAYS * 86_400_000)),
  }));
  const upcoming = d.items.filter((i) => i.kind === "scheduled" && i.at.getTime() >= now.getTime());
  const missed = d.items.filter((i) => i.kind === "missed").slice(-5).reverse();
  const past = d.items.filter((i) => i.at.getTime() < now.getTime() && i.at.getTime() >= now.getTime() - 30 * 86_400_000);
  const count = (...kinds: CalendarKind[]) => past.filter((i) => kinds.includes(i.kind)).length;
  const tiles = [
    { label: "Posts scheduled", value: upcoming.length, hint: upcoming[0] ? `next ${formatWhen(upcoming[0].at, d.timeZone)}` : "nothing waiting", kind: "scheduled" },
    { label: "Posts published", value: count("posted"), hint: "last 30 days", kind: "posted" },
    { label: "Not posted", value: count("missed"), hint: "scheduled, did not go out", kind: "missed" },
    { label: "Agent work", value: count("article", "ads", "reddit", "audit"), hint: "articles, ad plans, scans, audits", kind: "article" },
  ];

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Calendar" }]}
        title="Calendar"
        sub="What is planned and what happened, by day. Schedule an approved post from its LinkedIn or Facebook page and it appears here."
      />
      {params.error && ERRORS[params.error] && <p className="card warn">{ERRORS[params.error]}</p>}
      {!params.error && params.done && NOTES[params.done] && <p className="card ok-note">{NOTES[params.done]}</p>}

      <div className="cal-wrap">
      <ul className="cal-tiles">
        {tiles.map((t) => (
          <li key={t.label} className="card">
            <span className="cal-tile-label">
              <span className={`cal-dot k-${t.kind}`} aria-hidden="true" /> {t.label}
            </span>
            <strong>{t.value}</strong>
            <span className="muted small">{t.hint}</span>
          </li>
        ))}
      </ul>
      <div className="cal-layout">
        <section className="card cal-main">
          <CalendarView
            timeZone={d.timeZone}
            labels={KIND_LABELS}
            items={d.items.map((i) => ({ id: i.id, kind: i.kind, title: i.title, at: i.at.toISOString(), href: i.href }))}
          />
        </section>

        <aside className="cal-rail">
          <section className="card">
            <h2>Coming up</h2>
            {upcoming.length === 0 ? (
              <p className="muted small">
                Nothing is scheduled. Approve a post on <Link href="/linkedin?show=approved">LinkedIn</Link> or <Link href="/facebook?show=approved">Facebook</Link>, then choose “Schedule”.
              </p>
            ) : (
              <ul className="cal-list">
                {upcoming.map((i) => (
                  <li key={i.id}>
                    <Link href={i.href}>
                      <span className="cal-when">{formatWhen(i.at, d.timeZone)}</span>
                      <span>{i.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {missed.length > 0 && (
            <section className="card">
              <h2>Not posted</h2>
              <p className="muted small">Scheduled posts that did not go out. The reason is on the post. Nothing is retried on its own.</p>
              <ul className="cal-list">
                {missed.map((i) => (
                  <li key={i.id}>
                    <Link href={i.href}>
                      <span className="cal-when">{formatWhen(i.at, d.timeZone)}</span>
                      <span>{i.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card">
            <h2>Time zone</h2>
            <p className="muted small">The clock this calendar and every schedule use, for everyone in the organisation.</p>
            <form action={setOrgTimeZone} className="cal-zone">
              <select name="timezone" defaultValue={d.timeZone} aria-label="Time zone">
                {timeZones().map((z) => (
                  <option key={z} value={z}>
                    {z.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
              <button className="mini">Save</button>
            </form>
          </section>
        </aside>
      </div>
      </div>
    </>
  );
}
