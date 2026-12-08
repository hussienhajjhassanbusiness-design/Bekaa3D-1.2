"use client";

import { useId, useState } from "react";

// Small dependency-free charts for /admin/analytics. Colours follow the
// series, never the rank: physical = primary green, STL = info blue (a
// validated pair, CVD dE ~30). Text stays in ink tokens; every chart has a
// text or table equivalent, so nothing is told by colour alone.

export const SERIES = {
  physical: { label: "Physical", swatch: "bg-primary" },
  stl: { label: "Digital files", swatch: "bg-info" },
} as const;

export function Legend() {
  return (
    <ul className="flex flex-wrap gap-4 text-xs text-on-surface-variant" aria-label="Legend">
      {(Object.keys(SERIES) as (keyof typeof SERIES)[]).map((key) => (
        <li key={key} className="flex items-center gap-2">
          <span aria-hidden="true" className={`inline-block h-3 w-3 rounded-sm ${SERIES[key].swatch}`} />
          {SERIES[key].label}
        </li>
      ))}
    </ul>
  );
}

export interface StackedColumn {
  key: string;
  label: string;
  physical: number;
  stl: number;
}

// Net revenue per bucket, physical stacked under STL. Negative nets (more
// refunded than earned in a bucket) draw as zero height; the table shows them.
export function StackedColumnChart({
  columns,
  format,
  title,
}: {
  columns: readonly StackedColumn[];
  format: (cents: number) => string;
  title: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const tooltipId = useId();
  const max = Math.max(1, ...columns.map((c) => Math.max(0, c.physical) + Math.max(0, c.stl)));
  const height = 180;
  const shown = active !== null ? columns[active] : undefined;
  const ticks = new Set([0, Math.floor((columns.length - 1) / 2), columns.length - 1]);

  return (
    <figure className="flex flex-col gap-3">
      <figcaption className="sr-only">{title}</figcaption>
      <Legend />
      <div className="relative">
        <p className="mb-1 text-xs text-on-surface-variant">{format(max)}</p>
        <div
          className="flex items-end gap-[2px] border-b border-outline-variant"
          style={{ height }}
          onMouseLeave={() => setActive(null)}
        >
          {columns.map((c, i) => {
            const phys = (Math.max(0, c.physical) / max) * height;
            const stl = (Math.max(0, c.stl) / max) * height;
            return (
              <button
                key={c.key}
                type="button"
                aria-label={`${c.label}: physical ${format(c.physical)}, digital files ${format(c.stl)}`}
                aria-describedby={active === i ? tooltipId : undefined}
                // Too narrow to tap on a phone; touch users get the same data from "Show as table".
                className="pointer-events-none flex h-full min-w-[6px] flex-1 flex-col items-stretch justify-end gap-[2px] rounded-t-[4px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary tablet:pointer-events-auto"
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              >
                {stl > 0 && <span className="block rounded-t-[4px] bg-info" style={{ height: stl }} />}
                {phys > 0 && (
                  <span className={`block bg-primary ${stl > 0 ? "" : "rounded-t-[4px]"}`} style={{ height: phys }} />
                )}
              </button>
            );
          })}
        </div>
        {shown && (
          <div
            id={tooltipId}
            role="tooltip"
            className="pointer-events-none absolute right-0 top-0 rounded-control border border-outline-variant bg-surface-container-lowest px-3 py-2 text-xs text-on-surface shadow-lg"
          >
            <p className="font-semibold">{shown.label}</p>
            <p>Physical: {format(shown.physical)}</p>
            <p>Digital files: {format(shown.stl)}</p>
            <p>Total: {format(shown.physical + shown.stl)}</p>
          </div>
        )}
        {/* First, middle and last period only: whole labels, never squeezed into a column. */}
        <div className="mt-1 flex justify-between gap-2 whitespace-nowrap text-xs text-on-surface-variant" aria-hidden="true">
          {[...ticks].map((i) => (
            <span key={columns[i]!.key}>{columns[i]!.label}</span>
          ))}
        </div>
      </div>
    </figure>
  );
}

export interface BarItem {
  key: string;
  label: string;
  value: number;
  display: string;
}

// One series, horizontal: label, bar, value. A list, so it reads as text.
export function BarList({ items, label }: { items: readonly BarItem[]; label: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ol aria-label={label} className="flex flex-col gap-3">
      {items.map((item) => (
        <li key={item.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1" title={`${item.label}: ${item.display}`}>
          <span className="truncate text-body-md text-on-surface">{item.label}</span>
          <span className="text-body-md font-semibold text-on-surface">{item.display}</span>
          <span className="col-span-2 h-2.5 rounded-r-[4px] bg-surface-container" aria-hidden="true">
            <span
              className="block h-full rounded-r-[4px] bg-primary"
              style={{ width: `${Math.max(2, (Math.max(0, item.value) / max) * 100)}%` }}
            />
          </span>
        </li>
      ))}
    </ol>
  );
}
