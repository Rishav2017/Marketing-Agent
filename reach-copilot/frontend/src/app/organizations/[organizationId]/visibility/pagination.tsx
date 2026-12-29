import { Button } from "@/components/ui/button";
import { PAGE_SIZE } from "./data";

interface PaginationProps {
  /** Names what is paged, for screen readers. */
  label: string;
  page: number;
  total: number;
  onChange: (page: number) => void;
}

export function Pagination({ label, page, total, onChange }: PaginationProps) {
  if (total <= PAGE_SIZE) return null;
  const first = (page - 1) * PAGE_SIZE + 1;
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-3">
      <p aria-live="polite" className="text-small text-muted">
        {first} to {Math.min(total, page * PAGE_SIZE)} of {total}
      </p>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" disabled={page === 1} onClick={() => onChange(page - 1)}>
          Previous
        </Button>
        <Button
          variant="secondary"
          size="sm"
          disabled={page * PAGE_SIZE >= total}
          onClick={() => onChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}
