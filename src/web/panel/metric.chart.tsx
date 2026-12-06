import { type KeyboardEvent, type PointerEvent, useState } from "react";
import type { MetricRange } from "@/shared/monitor.types";
import { InfoTip } from "@/web/components/info-tip";
import { Button } from "@/web/components/ui/button";
import { tHistory } from "@/web/i18n/en.history";
import { tMetrics } from "@/web/i18n/en.metrics";
import { formatDateTime } from "@/web/shared/format";
import { Sparkline, type SparkPoint, seriesStats, sparklineSummary } from "./sparkline";

const t = tMetrics.chart;
const th = tHistory.trends;
/** Ranges every history endpoint accepts. */
export const RANGES: readonly MetricRange[] = ["24h", "7d"];
/** The sampler writes every minute and buckets are ≥ 15 min, so a 5 min poll is plenty for history charts. */
export const HISTORY_REFRESH_MS = 300_000;

/** Samples with a value a chart needs before it is drawn (fewer reads as a stray dot, not a trend). */
export const MIN_CHART_POINTS = 3;

/** Whether a series has at least MIN_CHART_POINTS samples with a value at distinct times. */
export const hasEnoughPoints = (points: readonly SparkPoint[]): boolean =>
  new Set(points.flatMap((p) => (p.v === null ? [] : [p.t]))).size >= MIN_CHART_POINTS;

/** Index of the point with a value closest in time to `frac` (0 = first, 1 = last point); null when none has one. */
export function nearestIndex(points: readonly SparkPoint[], frac: number): number | null {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  const target = first.t + Math.min(1, Math.max(0, frac)) * (last.t - first.t);
  let best: number | null = null;
  for (const [i, p] of points.entries()) {
    if (p.v === null) continue;
    const bp = best === null ? undefined : points[best];
    if (!bp || Math.abs(p.t - target) < Math.abs(bp.t - target)) best = i;
  }
  return best;
}

/** Next index with a value from `from` in direction `step` (±1); `from` itself when there is none. */
export function stepIndex(points: readonly SparkPoint[], from: number, step: 1 | -1): number {
  for (let i = from + step; i >= 0 && i < points.length; i += step) if (points[i]?.v != null) return i;
  return from;
}

/**
 * Sparkline you can inspect: hover, tap or drag shows the value and time of the nearest sample; when focused, ←/→
 * step through samples (Home/End jump). It is a slider over the samples, so screen readers read the value text.
 */
export function MetricChart({
  points,
  bucketSec,
  label,
  fmt,
  domain,
}: {
  points: readonly SparkPoint[];
  bucketSec: number;
  label: string;
  fmt: (v: number) => string;
  domain?: readonly [number, number];
}) {
  const [active, setActive] = useState<number | null>(null);
  const first = points[0];
  const last = points.at(-1);
  const p = active === null ? undefined : points[active];
  const span = first && last ? last.t - first.t : 0;
  const x = p && first ? (span === 0 ? 50 : ((p.t - first.t) / span) * 100) : null;
  const readout = p && p.v !== null ? t.at(fmt(p.v), formatDateTime(new Date(p.t).toISOString())) : t.hint;

  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width > 0) setActive(nearestIndex(points, (e.clientX - box.left) / box.width));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const lastIdx = nearestIndex(points, 1);
    if (lastIdx === null) return;
    const cur = active ?? lastIdx;
    const next =
      e.key === "ArrowLeft"
        ? stepIndex(points, cur, -1)
        : e.key === "ArrowRight"
          ? stepIndex(points, cur, 1)
          : e.key === "Home"
            ? nearestIndex(points, 0)
            : e.key === "End"
              ? lastIdx
              : e.key === "Escape"
                ? null
                : undefined;
    if (next === undefined) return;
    e.preventDefault();
    setActive(next);
  };

  return (
    <div className="flex flex-col gap-1">
      <div
        role="slider"
        tabIndex={0}
        aria-label={`${label} ${t.keys}`}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, points.length - 1)}
        aria-valuenow={active ?? Math.max(0, points.length - 1)}
        aria-valuetext={readout}
        className="relative touch-pan-y rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onPointerMove={onPointer}
        onPointerDown={onPointer}
        onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        <Sparkline points={points} bucketSec={bucketSec} label={label} domain={domain} />
        {x !== null && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-px bg-foreground/40"
            style={{ left: `${x}%` }}
          />
        )}
      </div>
      {/* Screen readers get the same text as the slider's value. */}
      <p className="min-h-4 text-xs text-muted-foreground tabular-nums" aria-hidden>
        {readout}
      </p>
    </div>
  );
}

/** 24 hours / 7 days segmented control. */
export function RangeToggle({ range, onChange }: { range: MetricRange; onChange: (r: MetricRange) => void }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a two-button segmented control, not a form fieldset
    <div role="group" aria-label={th.rangeLabel} className="flex gap-1">
      {RANGES.map((r) => (
        <Button
          key={r}
          size="sm"
          variant={r === range ? "secondary" : "ghost"}
          aria-pressed={r === range}
          onClick={() => onChange(r)}
          className="pointer-coarse:h-11"
        >
          {th.range[r]}
        </Button>
      ))}
    </div>
  );
}

/** Card with a label, low–high of the range, optional (i) explanation and an inspectable chart. */
export function ChartCard(props: {
  label: string;
  range: MetricRange;
  points: readonly SparkPoint[];
  bucketSec: number;
  fmt: (v: number) => string;
  domain?: readonly [number, number];
  help?: string;
}) {
  const enough = hasEnoughPoints(props.points);
  const st = enough ? seriesStats(props.points) : null;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card px-4 py-3 shadow-xs">
      <div className="flex min-h-6 items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-1 font-medium text-muted-foreground">
          {props.label}
          {props.help && <InfoTip label={tMetrics.aboutThis(props.label)} text={props.help} />}
        </span>
        <span className="text-muted-foreground tabular-nums">
          {!st ? null : st.min === st.max ? props.fmt(st.min) : th.minMax(props.fmt(st.min), props.fmt(st.max))}
        </span>
      </div>
      {enough ? (
        // A constant series draws as a flat line through the middle (sparklinePath) with its one value above.
        <MetricChart
          points={props.points}
          bucketSec={props.bucketSec}
          domain={props.domain}
          fmt={props.fmt}
          label={sparklineSummary(props.label, props.range, props.points, props.fmt)}
        />
      ) : (
        <p className="flex h-8 items-center text-xs text-muted-foreground">{tMetrics.chart.notEnough}</p>
      )}
    </div>
  );
}
