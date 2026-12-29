import clsx from "clsx";
import type { ComponentProps } from "react";

/** Scrolls sideways on small screens. The wrapper takes focus so arrow keys can scroll it. */
export function Table({ label, className, ...props }: ComponentProps<"table"> & { label: string }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="focus-ring overflow-x-auto rounded-card border border-line bg-surface"
    >
      <table
        {...props}
        aria-label={label}
        className={clsx("w-full border-collapse text-left tabular-nums", className)}
      />
    </div>
  );
}

export function TableHead(props: ComponentProps<"thead">) {
  return <thead {...props} />;
}

export function TableBody({ className, ...props }: ComponentProps<"tbody">) {
  return <tbody {...props} className={clsx("[&>tr]:hover:bg-hover", className)} />;
}

export function TableRow({ className, ...props }: ComponentProps<"tr">) {
  return (
    <tr
      {...props}
      className={clsx("border-b border-line transition-colors last:border-b-0", className)}
    />
  );
}

export function TableHeader({ className, ...props }: ComponentProps<"th">) {
  return (
    <th
      scope="col"
      {...props}
      className={clsx(
        "border-b border-line px-4 py-2.5 text-small font-medium whitespace-nowrap text-muted",
        className,
      )}
    />
  );
}

export function TableCell({ className, ...props }: ComponentProps<"td">) {
  return <td {...props} className={clsx("px-4 py-3 align-middle", className)} />;
}
