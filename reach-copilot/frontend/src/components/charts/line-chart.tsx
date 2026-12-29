"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { linkClass } from "@/components/ui/link-class";
import { SeriesKey, seriesColor, SeriesShape, type SeriesSlot } from "./series";

const HEIGHT = 220;
const MARGIN = { top: 10, right: 14, bottom: 26, left: 44 };
const LABEL_WIDTH = 64;
/** With more points than this, only line ends and lone points get a marker. */
const MAX_MARKED_POINTS = 16;

export interface LineSeries {
  key: string;
  name: string;
  slot: SeriesSlot;
  /** One for each point. Null means there is no number, and leaves a gap in the line. */
  values: readonly (number | null)[];
  /** What a value is based on, such as "4 of 10 answers". One for each point. */
  notes?: readonly (string | null)[];
}

interface LineChartProps {
  /** What is measured. Names the chart for screen readers. */
  label: string;
  /** What one point is, such as "Week". */
  pointName: string;
  points: readonly { key: string; label: string; shortLabel: string }[];
  series: readonly LineSeries[];
  format: (value: number) => string;
  /** Marks on the value axis, lowest first. Left out, whole numbers that fit the values and 0. */
  ticks?: readonly number[];
}

export function wholeTicks(max: number) {
  const rough = Math.max(max, 1) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].find((size) => size * power >= rough)! * power);
  const count = Math.max(1, Math.ceil(max / step));
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}

/** Splits a line where numbers are missing, so a gap never looks like a value. */
function unbroken(values: readonly (number | null)[]) {
  const parts: number[][] = [];
  values.forEach((value, index) => {
    if (value === null) return;
    if (index > 0 && values[index - 1] !== null) parts.at(-1)!.push(index);
    else parts.push([index]);
  });
  return parts;
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * Lines over time. The names above it double as the readout: they show the numbers of the
 * point under the pointer, or the one chosen with the arrow keys, and otherwise the latest.
 */
export function LineChart({ label, pointName, points, series, format, ticks }: LineChartProps) {
  const [ref, width] = useWidth();
  const [chosen, setChosen] = useState<string | null>(null);
  if (points.length === 0) return null;

  const last = points.length - 1;
  const found = points.findIndex(({ key }) => key === chosen);
  const active = found === -1 ? last : found;

  const numbers = series.flatMap(({ values }) => values.filter((value) => value !== null));
  const lowest = Math.min(0, ...numbers);
  const below = lowest < 0 ? wholeTicks(-lowest).slice(1).reverse().map((mark) => -mark) : [];
  const marks = ticks ?? [...below, ...wholeTicks(Math.max(0, ...numbers))];
  const [bottom, top] = [marks[0], marks.at(-1)!];
  const plotWidth = Math.max(width - MARGIN.left - MARGIN.right, 1);
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
  const x = (index: number) =>
    MARGIN.left + (last === 0 ? plotWidth / 2 : (index / last) * plotWidth);
  const y = (value: number) => MARGIN.top + plotHeight * (1 - (value - bottom) / (top - bottom));
  const labelEvery = Math.ceil(points.length / Math.max(1, Math.floor(plotWidth / LABEL_WIDTH)));

  const read = ({ values, notes }: LineSeries, index: number) => {
    const value = values[index];
    return { value: value === null ? "No data" : format(value), note: notes?.[index] };
  };

  function follow(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const index = Math.round(((event.clientX - box.left) / box.width) * last);
    setChosen(points[Math.min(last, Math.max(0, index))].key);
  }

  function move(event: KeyboardEvent) {
    const target = {
      ArrowLeft: active - 1,
      ArrowDown: active - 1,
      ArrowRight: active + 1,
      ArrowUp: active + 1,
      Home: 0,
      End: last,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    setChosen(points[Math.min(last, Math.max(0, target))].key);
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-col gap-1">
        <p className="text-small text-muted">{points[active].label}</p>
        <ul className="flex flex-wrap gap-x-6 gap-y-1">
          {series.map((line) => {
            const { value, note } = read(line, active);
            return (
              <li key={line.key} className="flex items-center gap-2">
                <SeriesKey slot={line.slot} />
                <span className="text-muted">{line.name}</span>
                <span className="font-semibold">{value}</span>
                {note && <span className="text-small text-muted">{note}</span>}
              </li>
            );
          })}
        </ul>
      </div>
      <div ref={ref} className="relative" style={{ height: HEIGHT }}>
        <svg aria-hidden width={width} height={HEIGHT} className="absolute inset-0 overflow-visible">
          {marks.map((mark) => (
            <g key={mark}>
              <line
                x1={MARGIN.left}
                x2={MARGIN.left + plotWidth}
                y1={y(mark)}
                y2={y(mark)}
                stroke={mark === 0 ? "var(--color-control)" : "var(--color-line)"}
              />
              <text
                x={MARGIN.left - 8}
                y={y(mark)}
                dy="0.35em"
                textAnchor="end"
                className="fill-muted text-caption tabular-nums"
              >
                {format(mark)}
              </text>
            </g>
          ))}
          {points.map(
            ({ key, shortLabel }, index) =>
              (last - index) % labelEvery === 0 && (
                <text
                  key={key}
                  x={x(index)}
                  y={HEIGHT - 6}
                  textAnchor={last > 0 && index === last ? "end" : "middle"}
                  dx={last > 0 && index === last ? MARGIN.right : 0}
                  className="fill-muted text-caption"
                >
                  {shortLabel}
                </text>
              ),
          )}
          <line
            x1={x(active)}
            x2={x(active)}
            y1={MARGIN.top}
            y2={MARGIN.top + plotHeight}
            stroke="var(--color-control)"
          />
          {series.map(({ key, slot, values }) => (
            <g key={key}>
              {unbroken(values).map((part) => (
                <polyline
                  key={part[0]}
                  points={part.map((index) => `${x(index)},${y(values[index]!)}`).join(" ")}
                  fill="none"
                  stroke={seriesColor(slot)}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}
              {unbroken(values).flatMap((part) =>
                part
                  .filter(
                    (index) =>
                      points.length <= MAX_MARKED_POINTS ||
                      index === active ||
                      index === part[0] ||
                      index === part.at(-1),
                  )
                  .map((index) => (
                    <SeriesShape key={index} slot={slot} x={x(index)} y={y(values[index]!)} />
                  )),
              )}
            </g>
          ))}
        </svg>
        <div
          role="slider"
          tabIndex={0}
          aria-label={`${label}: ${pointName}`}
          aria-valuemin={1}
          aria-valuemax={points.length}
          aria-valuenow={active + 1}
          aria-valuetext={[
            points[active].label,
            ...series.map((line) => {
              const { value, note } = read(line, active);
              return `${line.name} ${value}${note ? `, ${note}` : ""}`;
            }),
          ].join("; ")}
          onPointerMove={follow}
          onPointerDown={follow}
          onPointerLeave={({ pointerType }) => pointerType === "mouse" && setChosen(null)}
          onKeyDown={move}
          className="focus-ring absolute touch-pan-y rounded-small"
          style={{
            left: MARGIN.left,
            top: MARGIN.top,
            width: plotWidth,
            height: plotHeight,
          }}
        />
      </div>
      <details>
        <summary className={`${linkClass} w-fit cursor-pointer text-small`}>
          Show these numbers as a table
        </summary>
        <div className="mt-3">
          <Table label={label}>
            <TableHead>
              <TableRow>
                <TableHeader>{pointName}</TableHeader>
                {series.map(({ key, name }) => (
                  <TableHeader key={key}>{name}</TableHeader>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {points.map((point, index) => (
                <TableRow key={point.key}>
                  <TableHeader scope="row">{point.label}</TableHeader>
                  {series.map((line) => {
                    const { value, note } = read(line, index);
                    return (
                      <TableCell key={line.key} className="whitespace-nowrap">
                        {value}
                        {note && <span className="text-small text-muted"> ({note})</span>}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>
    </div>
  );
}
