import Link from "next/link";
import { LoadProblem } from "@/components/load-problem";
import { Card } from "@/components/ui/card";
import { linkClass } from "@/components/ui/link-class";
import { Skeleton } from "@/components/ui/skeleton";
import { useOrganization } from "@/lib/organization";
import { useEngines } from "./visibility/data";
import { CHECKS_SHOWN } from "./visibility-rates";
import { Trend } from "./visibility/trend";

/** One line for each engine. They are never added up, because engines differ. */
export function VisibilityChart() {
  const { can, pagePath } = useOrganization();
  const query = useEngines(CHECKS_SHOWN);
  const engines = query.data;
  const title = "AI visibility by engine";
  if (engines && engines.length > 0) {
    return (
      <div className="flex flex-col gap-3">
        <Trend title={title} engines={engines} />
        <p className="text-small text-muted">
          Measured in the last {CHECKS_SHOWN} weekly checks, whatever the period above.{" "}
          <Link href={pagePath("/visibility")} className={linkClass}>
            See what each engine said
          </Link>
        </p>
      </div>
    );
  }
  return (
    <Card title={title}>
      {engines ? (
        <p className="text-muted">
          No AI assistant was asked about your brand yet.{" "}
          <Link href={pagePath("/visibility")} className={linkClass}>
            {can("manage_discovery") ? "Add questions that buyers ask" : "See how this works"}
          </Link>
        </p>
      ) : query.error ? (
        <LoadProblem title="AI visibility could not be loaded" query={query} />
      ) : (
        <Skeleton className="h-64 w-full" />
      )}
    </Card>
  );
}
