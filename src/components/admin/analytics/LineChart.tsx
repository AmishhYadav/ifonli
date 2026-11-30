export interface LineSeries {
  name: string;
  values: readonly (number | null)[];
  /** Dashed, muted line (the previous period). */
  compare?: boolean;
  /** Tailwind text colour class for the line (`currentColor`). */
  colorClass?: string;
}

/**
 * Hand-rolled SVG line chart (no chart library), one or more series over the same labels. The previous
 * period is drawn dashed. Each point has a native tooltip; the SVG is one labelled image with a summary.
 */
export function LineChart({
  labels,
  series,
  ariaLabel,
  format,
  height = 180,
}: {
  labels: readonly string[];
  series: readonly LineSeries[];
  ariaLabel: string;
  format: (v: number) => string;
  height?: number;
}) {
  const width = 640;
  const padTop = 10;
  const padBottom = 22;
  const padLeft = 0;
  const plotH = height - padTop - padBottom;
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const max = Math.max(0, ...all);
  const n = Math.max(1, labels.length);
  const x = (i: number) => (n === 1 ? width / 2 : padLeft + (i / (n - 1)) * (width - padLeft));
  const y = (v: number) => padTop + plotH - (max > 0 ? (v / max) * plotH : 0);
  const labelIdx = new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1]);
  const main = series.find((s) => !s.compare) ?? series[0];
  const total = main ? main.values.reduce<number>((t, v) => t + (v ?? 0), 0) : 0;
  const summary = max > 0 ? `${ariaLabel}. Peak ${format(max)}.` : `${ariaLabel}. No data in this range.`;

  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={summary} className="h-auto w-full overflow-visible">
        {[0.5, 1].map((f) => (
          <line
            key={f}
            x1="0"
            x2={width}
            y1={padTop + plotH - f * plotH}
            y2={padTop + plotH - f * plotH}
            className="stroke-admin-border"
            strokeDasharray="2 4"
            strokeWidth="1"
          />
        ))}
        <line x1="0" x2={width} y1={padTop + plotH} y2={padTop + plotH} className="stroke-admin-border" strokeWidth="1" />
        {max > 0 ? (
          <text x="2" y={padTop + 10} className="fill-admin-ink-faint" fontSize="10">
            {format(max)}
          </text>
        ) : null}
        {series.map((s) => {
          const pts = s.values.map((v, i) => (v === null ? null : ([x(i), y(v)] as const)));
          const d = pts
            .map((p, i) => (p ? `${i === 0 || !pts[i - 1] ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}` : ""))
            .join("");
          const area =
            !s.compare && pts.every(Boolean) && pts.length > 1
              ? `${d}L${x(pts.length - 1).toFixed(1)},${padTop + plotH}L${x(0).toFixed(1)},${padTop + plotH}Z`
              : null;
          return (
            <g key={s.name} className={s.colorClass ?? (s.compare ? "text-admin-ink-faint" : "text-admin-primary")}>
              {area ? <path d={area} fill="currentColor" opacity="0.08" /> : null}
              <path
                d={d}
                fill="none"
                stroke="currentColor"
                strokeWidth={s.compare ? 1.5 : 2.25}
                strokeDasharray={s.compare ? "5 4" : undefined}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
              {pts.map((p, i) =>
                p ? (
                  <circle key={i} cx={p[0]} cy={p[1]} r={labels.length > 45 ? 6 : 8} fill="transparent">
                    <title>{`${s.name} · ${labels[i]}: ${format(s.values[i] ?? 0)}`}</title>
                  </circle>
                ) : null,
              )}
            </g>
          );
        })}
        {labels.map((l, i) =>
          labelIdx.has(i) ? (
            <text
              key={l + i}
              x={x(i)}
              y={height - 6}
              textAnchor={labels.length === 1 ? "middle" : i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle"}
              className="fill-admin-ink-muted"
              fontSize="11"
            >
              {l}
            </text>
          ) : null,
        )}
      </svg>
      {series.length > 1 ? (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-admin-ink-muted" aria-hidden>
          {series.map((s) => (
            <li key={s.name} className={`flex items-center gap-1.5 ${s.colorClass ?? (s.compare ? "text-admin-ink-faint" : "text-admin-primary")}`}>
              <svg width="18" height="6" aria-hidden>
                <line x1="0" x2="18" y1="3" y2="3" stroke="currentColor" strokeWidth="2" strokeDasharray={s.compare ? "4 3" : undefined} />
              </svg>
              <span className="text-admin-ink-muted">{s.name}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <span className="sr-only">{`Total ${format(total)}.`}</span>
    </div>
  );
}
