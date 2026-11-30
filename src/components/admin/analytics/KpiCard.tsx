import { ArrowDownRight, ArrowUpRight } from "lucide-react";

import { Card, cn } from "@/components/admin/ui";

/** A headline metric for the chosen range, with its change against the previous period. */
export function KpiCard({
  label,
  value,
  change,
  hint,
  invert = false,
}: {
  label: string;
  value: string;
  /** Relative change, 0.12 = +12%; null when there is nothing to compare with. */
  change: number | null;
  hint?: string;
  /** A rise is bad (for example the return rate). */
  invert?: boolean;
}) {
  const up = change !== null && change > 0.0005;
  const down = change !== null && change < -0.0005;
  const good = invert ? down : up;
  const bad = invert ? up : down;
  return (
    <Card className="p-4">
      <p className="text-[13px] font-medium text-admin-ink-muted">{label}</p>
      <p className="tabular mt-1.5 font-admin-display text-2xl leading-none font-bold tracking-tight">{value}</p>
      <p className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-admin-ink-muted">
        {change === null ? (
          <span>No earlier data</span>
        ) : (
          <span
            className={cn(
              "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-semibold",
              good && "bg-admin-success-soft text-admin-success",
              bad && "bg-admin-danger-soft text-admin-danger",
              !good && !bad && "bg-admin-surface-2 text-admin-ink-muted",
            )}
          >
            {up ? <ArrowUpRight aria-hidden className="size-3" /> : down ? <ArrowDownRight aria-hidden className="size-3" /> : null}
            {`${change > 0 ? "+" : ""}${(change * 100).toFixed(1)}%`}
          </span>
        )}
        <span>{hint ?? "vs previous period"}</span>
      </p>
    </Card>
  );
}
