import { PageHeader } from "@/app/ui";

export const metadata = { title: "Backlinks" };

export default function Page() {
  return (
    <>
      <PageHeader crumbs={[{ label: "SEO" }, { label: "Off Page" }, { label: "Backlinks" }]} title="Backlinks" sub="See who links to your site: total backlinks, referring domains, new and lost links, and the anchor text they use." />
      <section className="card empty">
        <p>
          <strong>Coming soon.</strong>
        </p>
        <p>This page is not built yet. Nothing is looked up or charged from here.</p>
      </section>
    </>
  );
}
