import { cn } from "cn";
import type { ReactNode } from "react";
import { Link } from "react-router";
import type { CpuCore, LiveMetrics, MetricsSection, ProcessUsage, TunnelMetrics } from "@/shared/metrics.types";
import type { Battery } from "@/shared/panel.types";
import { InfoTip } from "@/web/components/info-tip";
import { Section } from "@/web/components/section";
import { type StatusTone, TONE_FILL, TONE_TEXT } from "@/web/components/status.tone";
import { tMetrics } from "@/web/i18n/en.metrics";
import { formatDateTime, formatDuration, formatMegabytes, formatNumber, formatPercent } from "@/web/shared/format";
import { useApiQuery } from "@/web/shared/use-api-query";
import { PANEL_REFRESH_MS, panelUrl } from "./panel.api";

const t = tMetrics;
const v = tMetrics.vitals;
const DASH = "–";

/** Processor activity (clock % of top speed) at/above which the phone counts as busy / very busy. */
export const CPU_BUSY_PCT = 70;
export const CPU_VERY_BUSY_PCT = 90;
/** Battery health values that are a danger (the rest besides GOOD/UNKNOWN are a warning). */
const HEALTH_DANGER = new Set(["DEAD", "OVER_VOLTAGE"]);

/** Tone of the processor activity proxy. */
export const cpuTone = (pct: number | null): StatusTone | undefined =>
  pct === null ? undefined : pct >= CPU_VERY_BUSY_PCT ? "danger" : pct >= CPU_BUSY_PCT ? "warning" : "success";

/** "+850 mA in" / "420 mA out"; null when the phone gives no current reading. */
export function powerText(currentMa: number | null | undefined): string | null {
  if (currentMa == null) return null;
  const ma = formatNumber(Math.abs(Math.round(currentMa)));
  return currentMa >= 0 ? v.charging(ma) : v.draining(ma);
}

/** Plain label and tone of Android's raw battery health; null when unknown or not reported. */
export function healthView(health: string | null | undefined): { text: string; tone: StatusTone } | null {
  if (!health || health === "UNKNOWN") return null;
  const text = v.healthValue[health] ?? health;
  return { text, tone: health === "GOOD" ? "success" : HEALTH_DANGER.has(health) ? "danger" : "warning" };
}

/**
 * Value (+ small unit line) and tone of the tunnel tile: no Cloudflare connection is a danger; errors in the last
 * minute a warning.
 */
export function tunnelView(tn: TunnelMetrics): { value: string; unit?: string; tone: StatusTone | undefined } {
  if (tn.haConnections === 0) return { value: v.tunnelNone, tone: "danger" };
  if (tn.reqPerMin === null) return { value: t.waiting, tone: undefined };
  return {
    value: formatNumber(tn.reqPerMin, 1),
    unit: v.tunnelUnit,
    tone: (tn.errPerMin ?? 0) > 0 ? "warning" : undefined,
  };
}

/** Site/service detail link of a consumer. */
export const consumerHref = (p: Pick<ProcessUsage, "kind" | "name">): string =>
  p.kind === "site" ? `/panel/sites/${encodeURIComponent(p.name)}#usage` : "/panel/services";

function Tile(props: {
  className?: string;
  label: string;
  help?: string;
  value: ReactNode;
  tone?: StatusTone;
  hint?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-lg border bg-card px-4 py-3 shadow-xs max-md:gap-0.5 max-md:py-2.5",
        props.className,
      )}
    >
      <span className="flex min-h-6 items-center justify-between gap-1 text-xs font-medium text-muted-foreground">
        {props.label}
        {props.help && <InfoTip label={t.aboutThis(props.label)} text={props.help} />}
      </span>
      <span className={cn("text-xl font-semibold break-words tabular-nums", props.tone && TONE_TEXT[props.tone])}>
        {props.value}
      </span>
      {props.hint && <span className="text-xs text-muted-foreground tabular-nums">{props.hint}</span>}
      {props.children}
    </div>
  );
}

/** One thin bar per core (height = clock % of top speed); labelled for screen readers. */
function CoreBars({ cores }: { cores: readonly CpuCore[] }) {
  return (
    <ul className="mt-1 flex h-6 items-end gap-0.5" aria-label={v.cores(cores.length)}>
      {cores.map((c) => (
        <li
          key={c.core}
          className="flex h-full flex-1 items-end rounded-sm bg-muted"
          aria-label={c.pct === null ? v.coreIdle(c.core) : v.coreBar(c.core, formatPercent(c.pct))}
          title={c.pct === null ? v.coreIdle(c.core) : v.coreBar(c.core, formatPercent(c.pct))}
        >
          <span
            className={cn("block w-full rounded-sm transition-[height]", TONE_FILL[cpuTone(c.pct) ?? "neutral"])}
            style={{ height: `${Math.max(4, Math.min(100, c.pct ?? 0))}%` }}
          />
        </li>
      ))}
    </ul>
  );
}

const off = (m: LiveMetrics, s: MetricsSection) => m.unavailable.includes(s);

/** The five live tiles; a section the phone can't read shows "–" and "Not available on this phone". */
export function VitalTiles({ m }: { m: LiveMetrics }) {
  const cpu = off(m, "cpu") ? null : m.cpu;
  const battery: Battery | null = off(m, "battery") ? null : m.battery;
  const tunnel = off(m, "tunnel") ? null : m.tunnel;
  const power = powerText(battery?.currentMa);
  const health = healthView(battery?.health);
  const tn = tunnel ? tunnelView(tunnel) : null;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
      <Tile
        label={v.cpu}
        help={v.cpuHelp}
        value={cpu?.avgPct == null ? DASH : formatPercent(cpu.avgPct)}
        tone={cpuTone(cpu?.avgPct ?? null)}
        hint={cpu ? v.cores(cpu.cpuCount) : t.notAvailable}
      >
        {cpu && cpu.cores.length > 0 && <CoreBars cores={cpu.cores} />}
      </Tile>
      {/* No tone: Android counts every app on the phone, so load is high by design (see the Overview's load line). */}
      <Tile
        label={v.load}
        value={cpu ? formatNumber(cpu.load[0], 1) : DASH}
        hint={cpu ? v.loadHint(v.cores(cpu.cpuCount)) : t.notAvailable}
      />
      <Tile
        label={v.uptime}
        value={cpu ? formatDuration(cpu.uptimeSec) : DASH}
        hint={cpu ? v.bootAt(formatDateTime(cpu.bootAt)) : t.notAvailable}
      />
      <Tile
        label={v.power}
        help={v.powerHelp}
        value={power ?? DASH}
        tone={battery?.currentMa != null && battery.currentMa > 0 ? "success" : undefined}
        hint={
          health ? (
            <span className={TONE_TEXT[health.tone]}>
              {v.health}: {health.text}
            </span>
          ) : power ? undefined : (
            t.notAvailable
          )
        }
      />
      {/* Fifth tile: spans the phone's 2-column row instead of sitting alone at half width. */}
      <Tile
        className="max-lg:col-span-2"
        label={v.tunnel}
        help={v.tunnelHelp}
        value={
          tn?.unit ? (
            <>
              {tn.value}
              <span className="block text-xs font-normal whitespace-nowrap text-muted-foreground">{tn.unit}</span>
            </>
          ) : (
            (tn?.value ?? DASH)
          )
        }
        tone={tn?.tone}
        hint={
          tunnel ? (
            <>
              {tunnel.errPerMin !== null && (
                <span className={tunnel.errPerMin > 0 ? TONE_TEXT.warning : undefined}>
                  {v.tunnelErrors(formatNumber(tunnel.errPerMin, 1))} ·{" "}
                </span>
              )}
              {v.tunnelLinks(tunnel.haConnections)}
            </>
          ) : (
            t.notAvailable
          )
        }
      />
    </div>
  );
}

/** Top consumers: name (links to the site), kind, processor and memory, with a relative bar on processor. */
export function TopConsumers({ list, unavailable }: { list: readonly ProcessUsage[]; unavailable: boolean }) {
  const max = Math.max(100, ...list.map((p) => p.cpuPct ?? 0));
  return (
    <section className="flex flex-col gap-2" aria-labelledby="top-consumers">
      <div className="flex items-center gap-1">
        <h3 id="top-consumers" className="text-sm font-medium">
          {t.top.title}
        </h3>
        <InfoTip label={t.aboutThis(t.top.cpu)} text={t.top.cpuHelp} />
      </div>
      {unavailable || list.length === 0 ? (
        <p className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
          {unavailable ? t.notAvailable : t.top.empty}
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border bg-card">
          {list.map((p) => {
            const cpu = p.cpuPct === null ? DASH : formatPercent(p.cpuPct);
            const ram = p.rssMb === null ? DASH : formatMegabytes(p.rssMb);
            return (
              <li key={`${p.kind}:${p.name}`} className="flex flex-col gap-1.5 px-4 py-2.5">
                {/* Phone: name gets the full line, details go below it; wider screens: one line. */}
                <div className="flex min-w-0 flex-col gap-0.5 text-sm sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                  <Link
                    to={consumerHref(p)}
                    className="min-w-0 truncate font-mono underline-offset-4 hover:underline sm:shrink"
                    aria-label={t.top.row(p.name, cpu, ram)}
                  >
                    {p.name}
                  </Link>
                  <span className="text-xs text-muted-foreground tabular-nums sm:shrink-0">
                    {t.top.kind[p.kind]} · {t.top.cpu} {cpu} · {t.top.ram} {ram}
                  </span>
                </div>
                <div className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div
                    className="h-full rounded-full bg-brand transition-[width]"
                    style={{ width: `${((p.cpuPct ?? 0) / max) * 100}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** "Phone right now" block of the Overview (lazy chunk): live vitals and top consumers, polled like the Overview. */
export function LiveVitals() {
  const query = useApiQuery<LiveMetrics>(panelUrl("/metrics/live"), PANEL_REFRESH_MS);
  const m = query.data;
  // Older server or a failed first read: the Overview's own tiles still show battery, memory and storage.
  if (!m) return null;
  return (
    <Section title={v.title} description={v.description}>
      <VitalTiles m={m} />
      <TopConsumers list={m.topProcesses} unavailable={off(m, "processes")} />
    </Section>
  );
}
