import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { linkClass } from "@/components/ui/link-class";

interface BreadcrumbsProps {
  /** The pages above this one, highest first. Build addresses with `pagePath`. */
  parents: { label: string; href: string }[];
  current: string;
}

/** Goes above <PageHeader> on pages below a sidebar entry, such as one opportunity. */
export function Breadcrumbs({ parents, current }: BreadcrumbsProps) {
  return (
    <nav aria-label="Breadcrumbs" className="mb-3 text-small">
      <ol className="flex flex-wrap items-center gap-1.5">
        {parents.map(({ label, href }) => (
          <li key={href} className="flex min-w-0 items-center gap-1.5">
            <Link href={href} className={`${linkClass} wrap-anywhere`}>
              {label}
            </Link>
            <ChevronRight aria-hidden className="size-3 shrink-0 text-muted" />
          </li>
        ))}
        <li aria-current="page" className="min-w-0 text-muted wrap-anywhere">
          {current}
        </li>
      </ol>
    </nav>
  );
}
