import { PageHeader } from "@/app/ui";

export const metadata = { title: "Backlink Audit" };

export default function Page() {
  return (
    <>
      <PageHeader crumbs={[{ label: "SEO" }, { label: "Off Page" }, { label: "Backlink Audit" }]} title="Backlink Audit" sub="Find the links that could hurt you: spammy sources, suspicious anchor text and links from a single network." />
      <section className="card empty">
        <p>
          <strong>Coming soon.</strong>
        </p>
        <p>This page is not built yet. Nothing is looked up or charged from here.</p>
      </section>
    </>
  );
}
