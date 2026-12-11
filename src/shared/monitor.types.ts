// Monitoring contract (PLAN/02 §3.1): problems, alerts, metric history. Problem rules live in overview.problems.ts.

/** What a problem is about. */
export type ProblemKind =
  | "service"
  | "app"
  | "domain"
  | "network"
  | "backup"
  | "security"
  | "disk"
  | "battery"
  | "host"
  | "alerts"
  | "site"
  // 0.9.0: the phone itself (reboot); kind "host" is reserved for one-shot notices
  | "device";

/** `info` (B4) = shown with tone info; never counted in verdicts/counts, never opens an alert event. */
export type ProblemSeverity = "info" | "warning" | "danger";

/** Stable codes: i18n key, dedupe key part, test fixture. Never rename; only add. */
export type ProblemCode =
  | "service_down"
  | "service_crash_loop"
  // 0.6.3: runsv of the service is gone (Android killed it); params.orphan = its process still runs without it
  | "service_unsupervised"
  // the list of site services cannot be read
  | "apps_unavailable"
  // Developer options → Disable child process restrictions is off: Android kills Termux children (sshd, runit, sites)
  | "child_process_restrictions"
  | "app_crash_loop"
  // PLAN/11 §4: the site's app runs but stopped answering local HTTP (params.restarted = the panel restarted it)
  | "site_hung"
  | "domain_unreachable"
  | "domain_http_error"
  | "internet_down"
  | "backup_not_configured"
  | "backup_failed"
  | "backup_partial"
  | "backup_stale"
  | "backup_item_stale"
  | "backup_status_error"
  | "backup_secrets_included"
  // Google Drive target needs attention (PLAN/10 §5); params { code: DriveErrorCode }
  | "backup_target_error"
  | "backup_space_low"
  | "key_mismatch"
  | "access_not_seen"
  | "disk_low"
  | "battery_low"
  | "battery_hot"
  // 0.9.0: Android reports a bad battery health (OVERHEAT, DEAD, …); params { health }
  | "battery_health_bad"
  // 0.9.0: info while the phone's uptime is short; params { bootAt, uptimeMin }
  | "phone_rebooted"
  // 0.9.0: median of the recent probes of a domain is above `monitor.slow_ms`; params { p50Ms, p95Ms, thresholdMs }
  | "domain_slow"
  | "alerts_failing"
  | "site_job_failed"
  // one-shot notices (kind "host"): stored closed, sent once, never shown in the Ringkasan list
  | "host_rebooted"
  | "panel_restarted_unexpectedly";

/** Interpolation values of a problem's copy. */
export type ProblemParams = Record<string, string | number | boolean | null>;

/** `id` = `${code}:${target}`; `since` = first seen (problem_event.opened_at), null before persisted; `href` = SPA path. */
export type Problem = {
  id: string;
  code: ProblemCode;
  kind: ProblemKind;
  target: string;
  severity: ProblemSeverity;
  params: ProblemParams;
  since: string | null;
  href: string;
};

/** Overview parts that can fail on their own. */
export type OverviewSection = "device" | "services" | "apps" | "domains" | "backup" | "security" | "activity";

/** State of the alert channel. */
export type AlertChannelState = "not_configured" | "disabled" | "ok" | "failing";

/** Why the last Telegram send failed. */
export type AlertErrorCode =
  | "telegram_token_invalid" // 401
  | "telegram_chat_not_found" // 400 "chat not found"
  | "telegram_chat_migrated" // 400 + parameters.migrate_to_chat_id (auto-saved)
  | "telegram_forbidden" // 403 (bot blocked / removed)
  | "telegram_conflict" // 409 (webhook set or another getUpdates poller)
  | "telegram_rate_limited" // 429 (+ retry_after)
  | "telegram_bad_request" // other 400
  | "telegram_unreachable"; // network, timeout, 5xx

/** GET /api/panel/alerts/status */
export type AlertStatus = {
  channel: "telegram";
  state: AlertChannelState;
  lastSentAt: string | null;
  lastError: AlertErrorCode | null;
  lastErrorAt: string | null;
  /** Due but undelivered (e.g. while offline). */
  pending: number;
};

/** POST /api/dev/alerts/test → 200 */
export type AlertTestResult = { ok: true; sentAt: string };

/** One chat the bot can see (POST /api/dev/alerts/telegram/chats). */
export type TelegramChat = { id: string; title: string; type: "private" | "group" | "supergroup" | "channel" };
/** POST /api/dev/alerts/telegram/chats → 200 */
export type TelegramChats = { chats: TelegramChat[] };

/** Thin status for the nav badge: GET /api/panel/status (no system calls; last sampler result; info excluded). */
export type PanelStatus = { danger: number; warning: number; sampledAt: string | null };

/** Typical load of this phone (load5, last 7 days); null until >= 24 h of samples. */
export type LoadBaseline = { p10: number; p50: number; p90: number; spanHours: number };

/** One domain check for the heartbeat strip; `status` null = no answer. */
export type DomainCheck = { at: string; status: number | null };

/** `range` of GET /api/panel/metrics. */
export type MetricRange = "24h" | "7d";
/** One bucket average of GET /api/panel/metrics. */
export type MetricPoint = {
  at: string;
  batteryPct: number | null;
  memAvailableMb: number | null;
  diskFreeMb: number | null;
  load5: number | null;
  /** 0.9.0 */
  batteryTempC: number | null;
  batteryCurrentMa: number | null;
  /** CPU clock as % of max (activity proxy, see CpuMetrics). */
  cpuFreqPct: number | null;
  load1: number | null;
  tunnelReqPerMin: number | null;
  tunnelErrPerMin: number | null;
  pgSizeMb: number | null;
  pgConnections: number | null;
};
/** GET /api/panel/metrics?range= — bucket averages, oldest first, at most 100 points (bounded, no pagination). */
export type MetricSeries = { range: MetricRange; bucketSec: number; points: MetricPoint[] };

/** Item of GET /api/panel/problems/history (newest first, `Page<ProblemEvent>`). */
export type ProblemEvent = {
  id: number;
  code: ProblemCode;
  kind: ProblemKind;
  target: string;
  severity: ProblemSeverity;
  params: ProblemParams;
  openedAt: string;
  closedAt: string | null;
  notified: boolean;
};
