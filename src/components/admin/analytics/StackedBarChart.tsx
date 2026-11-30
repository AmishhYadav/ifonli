export interface StackedDatum {
  label: string;
  values: readonly number[];
}

const COLORS = ["text-admin-primary", "text-admin-info", "text-admin-warning", "text-admin-success"];

/** SVG stacked bars (for example first-time vs returning orders per day), with a legend. */
export function StackedBarChart({
  data,
  keys,
  ariaLabel,
  height = 168,
}: {
  data: readonly StackedDatum[];
  keys: readonly string[];
  ariaLabel: string;
  height?: number;
}) {
  const width = 640;
  const padTop = 8;
  const padBottom = 22;
  const plotH = height - padTop - padBottom;
  const max = Math.max(0, ...data.map((d) => d.values.reduce((a, b) => a + b, 0)));
  const slot = data.length > 0 ? width / data.length : width;
  const barW = Math.max(1, Math.min(28, slot * 0.7));
  const labelIdx = new Set([0, Math.floor((data.length - 1) / 2), data.length - 1]);
  const totals = keys.map((_, k) => data.reduce((n, d) => n + (d.values[k] ?? 0), 0));
  const summary =
    max > 0 ? `${ariaLabel}. ${keys.map((k, i) => `${k}: ${totals[i]}`).join(", ")}.` : `${ariaLabel}. No data in this range.`;

  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={summary} className="h-auto w-full">
        <line x1="0" x2={width} y1={padTop + plotH} y2={padTop + plotH} className="stroke-admin-border" strokeWidth="1" />
        {data.map((d, i) => {
          const x = i * slot + (slot - barW) / 2;
          let acc = 0;
          return (
            <g key={d.label}>
              {d.values.map((v, k) => {
                const h = max > 0 ? (v / max) * plotH : 0;
                const yTop = padTop + plotH - acc - h;
                acc += h;
                return v > 0 ? (
                  <rect key={k} x={x} y={yTop} width={barW} height={h} rx="1.5" fill="currentColor" className={COLORS[k % COLORS.length]}>
                    <title>{`${d.label} · ${keys[k]}: ${v}`}</title>
                  </rect>
                ) : null;
              })}
              {labelIdx.has(i) ? (
                <text
                  x={Math.min(width - 2, Math.max(2, x + barW / 2))}
                  y={height - 6}
                  textAnchor={i === 0 ? "start" : i === data.length - 1 ? "end" : "middle"}
                  className="fill-admin-ink-muted"
                  fontSize="11"
                >
                  {d.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-admin-ink-muted" aria-hidden>
        {keys.map((k, i) => (
          <li key={k} className="flex items-center gap-1.5">
            <span className={`size-2.5 rounded-sm bg-current ${COLORS[i % COLORS.length]}`} />
            {k} <span className="tabular font-semibold text-admin-ink">{totals[i]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
