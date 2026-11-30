import type { ReactNode } from "react";

export interface BarListItem {
  label: ReactNode;
  key: string;
  value: number;
  /** Text shown at the end of the row ("₹1,299 · 4 orders"). */
  display: string;
}

/** Ranked horizontal bars with labels: top products, locations, devices, sources... */
export function BarList({
  items,
  empty = "No data in this range.",
  showShare = false,
}: {
  items: readonly BarListItem[];
  empty?: string;
  /** Show each row's share of the total. */
  showShare?: boolean;
}) {
  if (items.length === 0) return <p className="py-4 text-center text-[13px] text-admin-ink-muted">{empty}</p>;
  const max = Math.max(1, ...items.map((i) => i.value));
  const total = items.reduce((n, i) => n + i.value, 0);
  return (
    <ul className="grid gap-2.5">
      {items.map((i) => (
        <li key={i.key}>
          <div className="flex items-baseline justify-between gap-3 text-[13px]">
            <span className="min-w-0 truncate text-admin-ink">{i.label}</span>
            <span className="tabular shrink-0 text-admin-ink-muted">
              <span className="font-semibold text-admin-ink">{i.display}</span>
              {showShare && total > 0 ? ` · ${((i.value / total) * 100).toFixed(1)}%` : ""}
            </span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-admin-surface-2" aria-hidden>
            <div className="h-full rounded-full bg-admin-primary" style={{ width: `${(i.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
