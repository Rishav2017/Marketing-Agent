/** Give one thing the same slot in every chart, so its color and shape never change. */
export type SeriesSlot = 1 | 2 | 3 | 4;

export const seriesColor = (slot: SeriesSlot) => `var(--color-series-${slot})`;

const shapes: Record<SeriesSlot, string> = {
  1: "M-4.5 0a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0-9 0Z",
  2: "M-4 -4H4V4H-4Z",
  3: "M0 -5L5 4H-5Z",
  4: "M0 -5.5L5.5 0L0 5.5L-5.5 0Z",
};

/** The marker of a series. Each slot has its own shape, so color is never the only sign. */
export function SeriesShape({ slot, x = 0, y = 0 }: { slot: SeriesSlot; x?: number; y?: number }) {
  return (
    <path
      d={shapes[slot]}
      transform={`translate(${x} ${y})`}
      fill={seriesColor(slot)}
      stroke="var(--color-surface)"
      strokeWidth={2}
      paintOrder="stroke"
    />
  );
}

/** The line and marker that stand before the name of a series. */
export function SeriesKey({ slot }: { slot: SeriesSlot }) {
  return (
    <svg aria-hidden width={24} height={14} viewBox="-12 -7 24 14" className="shrink-0">
      <line x1={-12} x2={12} stroke={seriesColor(slot)} strokeWidth={2} />
      <SeriesShape slot={slot} />
    </svg>
  );
}
