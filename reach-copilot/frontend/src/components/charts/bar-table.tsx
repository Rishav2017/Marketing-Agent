import clsx from "clsx";

export interface Bar {
  key: string;
  name: string;
  value: number;
  /** What the value is based on, such as "4 of 10 answers". */
  note?: string;
  /** The one bar the chart is about. */
  highlight?: boolean;
}

interface BarTableProps {
  /** What is compared. Names the table for screen readers. */
  label: string;
  /** Names the columns for screen readers. */
  nameHeader: string;
  valueHeader: string;
  bars: readonly Bar[];
  format: (value: number) => string;
  /** The value of a full bar. Give charts side by side the same one. */
  max: number;
}

/** Horizontal bars. It is a real table with every number in it, so it needs no second one. */
export function BarTable({ label, nameHeader, valueHeader, bars, format, max }: BarTableProps) {
  return (
    <table aria-label={label} className="w-full table-fixed text-left">
      <thead className="sr-only">
        <tr>
          <th scope="col">{nameHeader}</th>
          <th scope="col">{valueHeader}</th>
        </tr>
      </thead>
      <tbody>
        {bars.map(({ key, name, value, note, highlight }) => (
          <tr key={key}>
            <th
              scope="row"
              className={clsx(
                "w-2/5 py-1.5 pr-3 align-top wrap-anywhere",
                highlight ? "font-semibold" : "font-regular",
              )}
            >
              {name}
            </th>
            <td className="py-1.5 align-top">
              <div className="flex items-center gap-2">
                <svg aria-hidden height={12} className="min-w-0 flex-1">
                  <line y1={0} y2={12} stroke="var(--color-control)" strokeWidth={2} />
                  {value > 0 && (
                    <rect
                      width={`${Math.min(100, (value / max) * 100)}%`}
                      height={12}
                      rx={3}
                      fill={highlight ? "var(--color-accent)" : "var(--color-control)"}
                    />
                  )}
                </svg>
                <span
                  className={clsx("w-10 shrink-0 text-right tabular-nums", highlight && "font-semibold")}
                >
                  {format(value)}
                </span>
              </div>
              {note && <span className="text-small text-muted">{note}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
