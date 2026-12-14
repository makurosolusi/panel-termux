// English text of every ProblemCode, shared by the Overview (web) and Telegram (server) so both say the same thing
// (PLAN/02 K2 §5.7, PLAN/08 §5). A deliberate exception to "UI strings live in src/web/i18n": the server needs the same
// words. The web imports only this module; the `id` overlay (problem.copy.id.ts, domain "problem") patches `tProblem`
// in place. The server never registers overlays and picks a language with `problemCopy(locale)` (problem.copy.ts).
import { formatBytes, formatDuration, formatNumber, formatTemperature } from "./format.number";
import { type Messages, msg } from "./i18n";
import type { AlertErrorCode, Problem, ProblemCode, ProblemParams } from "./monitor.types";
import { num, str } from "./problem.copy.params";

/** The part of a Problem the copy reads. */
export type ProblemText = Pick<Problem, "code" | "target" | "params">;

/** How a backup item reads mid-sentence; only databases have a meaningful own name (the others are fixed ids). */
// Google Drive target problems (PLAN/10 §5), by DriveErrorCode.
const DRIVE_TITLE: Partial<Record<string, string>> = {
  drive_api_off: "The Google Drive API is off",
  drive_scope_missing: "Google did not give Drive access",
  drive_no_refresh_token: "Google did not give long-term Drive access",
  drive_testing_expired: "Google stopped Drive access after 7 days",
  drive_access_revoked: "Google Drive access was removed",
  drive_quota_low: "Google Drive is almost full",
  drive_rate_limited: "Google Drive is busy",
  drive_unreachable: "Could not reach Google Drive",
};
const DRIVE_DETAIL: Partial<Record<string, string>> = {
  drive_api_off: "Turn on the Google Drive API in your Google Cloud project, wait a minute, then press Test.",
  drive_scope_missing: "Press Connect again and tick the Google Drive box on Google's screen.",
  drive_no_refresh_token: "Press Connect again in Settings → Backup.",
  drive_testing_expired: "Your Google app is still in Testing. Publish it, then press Reconnect.",
  drive_access_revoked: "Press Reconnect in Settings → Backup.",
  drive_quota_low: "A backup item was skipped so Gmail keeps working. Free up space or keep fewer days of backups.",
  drive_rate_limited: "The next backup will try again.",
  drive_unreachable: "No internet? The next backup will try again.",
};

const BACKUP_ITEM: Partial<Record<string, string>> = {
  globals: "Postgres roles",
  panel: "panel database",
  sites: "site files",
  cloudflared: "tunnel config",
  secrets: "secret keys",
};

function domainReason(_target: string, params: ProblemParams): string {
  const local = num(params.local);
  const port = num(params.port);
  if (num(params.status) === 530) return "Cloudflare can't reach the cloudflared tunnel on the phone.";
  if (params.dns === true && local !== null && local < 500)
    return "The phone can't look up this domain name (DNS), though the app answers locally. If the site opens from another network, only the phone's DNS is failing. Try Private DNS one.one.one.one in Android settings.";
  if (local !== null) return `The app on the phone answers ${local}, so the problem is in the tunnel.`;
  return port !== null ? `The app on port ${port} isn't answering.` : "The domain isn't answering from the internet.";
}

const ALERT_REASON: Partial<Record<AlertErrorCode, string>> = {
  telegram_token_invalid: "Telegram rejected the bot token. Check the token in Settings.",
  telegram_chat_not_found: "The target chat wasn't found. Send the bot a message, then pick the chat again.",
  telegram_forbidden: "The bot was blocked or removed from the group.",
  telegram_conflict: "Another app is using the bot (webhook).",
};
const ALERT_REASON_OTHER = "Telegram can't be reached from the phone.";

const n0 = (v: unknown) => formatNumber(num(v) ?? 0, 0, "en");

/** English problem copy: per code a title and a detail, `(target, params)`; plus the recovery lines. */
export const tProblem = msg("problem", {
  codes: {
    service_down: {
      title: (target: string) => `Service ${target} is down`,
      detail: (_target: string, params: ProblemParams) => {
        const sec = num(params.downSec);
        return sec === null ? "It should be running." : `It should be running. Down for ${formatDuration(sec, "en")}.`;
      },
    },
    service_crash_loop: {
      title: (target: string) => `Service ${target} keeps restarting`,
      detail: (target: string) => `runit starts it again but it stops right away. Check the ${target} log.`,
    },
    service_unsupervised: {
      title: (target: string, params: ProblemParams) =>
        params.orphan ? `Service ${target} runs without runit` : `runit no longer supervises ${target}`,
      detail: () =>
        "Android stopped its supervisor (runsv). Don't start runit by hand now: reboot the phone. Before that, turn on Developer options → Disable child process restrictions and set Termux, Termux:Boot and Termux:API battery to Unrestricted with Autostart on.",
    },
    child_process_restrictions: {
      title: () => "Android is set to kill background processes",
      detail: () =>
        "Developer options → Disable child process restrictions is off, so Android can stop sshd, runit and the sites at any time. Turn it on (steps: Sites → Setup), then press Check again.",
    },
    apps_unavailable: {
      title: () => "Site status can't be read",
      detail: () => "The panel can't read the site services, so it doesn't know whether the sites run.",
    },
    app_crash_loop: {
      title: (target: string) => `App ${target} keeps restarting`,
      detail: (_target: string, params: ProblemParams) =>
        `${n0(params.restarts10m)}× in the last 10 min. Check the app log.`,
    },
    site_hung: {
      title: (target: string) => `Site ${target} stopped answering`,
      detail: (_target: string, params: ProblemParams) =>
        params.restarted === true
          ? `Its app runs but gave no answer to ${n0(params.ticks)} checks in a row, so the panel restarted it. Check the app log if it happens again.`
          : `Its app runs but gave no answer to ${n0(params.ticks)} checks in a row. The panel restarts it by itself at most once per 30 min: restart it or check the app log.`,
    },
    domain_unreachable: { title: (target: string) => `${target} is unreachable`, detail: domainReason },
    domain_http_error: {
      title: (target: string, params: ProblemParams) => `${target} answers HTTP ${str(params.status)}`,
      detail: domainReason,
    },
    internet_down: {
      title: () => "The phone is offline",
      detail: () => "No domain can be reached from the phone. Alerts are sent once the connection is back.",
    },
    backup_not_configured: {
      title: () => "Backup isn't set up",
      detail: () => "Without a backup, site data is lost if the phone breaks. Set up R2/S3 storage.",
    },
    backup_failed: {
      title: () => "The last backup failed",
      detail: () => "See the details on the Backups page.",
    },
    backup_partial: {
      title: () => "The last backup only partly succeeded",
      detail: () => "See the failed items on the Backups page.",
    },
    backup_stale: {
      title: (_target: string, params: ProblemParams) => `No backup in the last ${n0(params.hours)} hours`,
      detail: () => "The daily backup may not be running.",
    },
    backup_item_stale: {
      title: (_target: string, params: ProblemParams) => {
        const hours = num(params.hours);
        const name = BACKUP_ITEM[str(params.itemKind)] ?? str(params.name);
        return hours === null
          ? `Backup of ${name} has never succeeded`
          : `Backup of ${name} hasn't succeeded for ${formatNumber(hours, 0, "en")} hours`;
      },
      detail: () => "This item failed in the last backup. See the Backups page.",
    },
    backup_status_error: {
      title: () => "Can't read the backup status",
      detail: () => "Open System health to see why.",
    },
    backup_target_error: {
      title: (_target: string, params: ProblemParams) =>
        DRIVE_TITLE[str(params.code)] ?? "Google Drive backups need attention",
      detail: (_target: string, params: ProblemParams) =>
        DRIVE_DETAIL[str(params.code)] ?? "Open Settings → Backup and press Test to see what Google says.",
    },
    backup_space_low: {
      title: () => "Google Drive is filling up",
      detail: (_target: string, params: ProblemParams) => {
        const days = num(params.days);
        return `Drive is ${n0(params.percent)}% full. Backups use ${n0(params.backupPercent)}% of it; the rest is other Google data (Gmail, Photos). ${
          days === null
            ? "Free up space before it gets in the way of backups."
            : days === 0
              ? "Backups have reached the limit now. Free up space or keep fewer days of backups."
              : `At this pace backups hit the limit in about ${n0(days)} days. Free up space or keep fewer days of backups.`
        }`;
      },
    },
    backup_secrets_included: {
      title: () => "Backups include secrets",
      detail: () =>
        "Tokens and keys are stored in the bucket too. Guard access to the bucket, or turn it off in Settings.",
    },
    key_mismatch: {
      title: () => "The data key doesn't match",
      detail: () => "Secret settings can't be decrypted. Open System health → Data key.",
    },
    access_not_seen: {
      title: () => "Cloudflare Access not detected",
      detail: () => "The panel was opened without going through Cloudflare Access. Check the Access rules.",
    },
    disk_low: {
      title: () => "Storage is almost full",
      detail: (_target: string, params: ProblemParams) =>
        `Only ${formatNumber(num(params.freePct) ?? 0, 1, "en")}% (${formatBytes(num(params.freeBytes) ?? 0, "en")}) free.`,
    },
    battery_low: {
      title: (_target: string, params: ProblemParams) => `Battery at ${n0(params.percent)}% and not charging`,
      detail: () => "The server goes down when the battery runs out. Plug in a charger.",
    },
    battery_hot: {
      title: (_target: string, params: ProblemParams) =>
        `Battery is hot (${formatTemperature(num(params.temperatureC), "en")})`,
      detail: () => "Move the phone somewhere cooler or take off its case.",
    },
    battery_health_bad: {
      title: (_target: string, params: ProblemParams) => `Android reports the battery as ${str(params.health)}`,
      detail: () => "Unplug the charger if the phone is hot; a dead or failing battery needs replacing.",
    },
    phone_rebooted: {
      title: (_target: string, params: ProblemParams) => `The phone restarted ${n0(params.uptimeMin)} min ago`,
      detail: () => "Sites and services start again on their own. Check that everything is running.",
    },
    domain_slow: {
      title: (target: string) => `${target} is answering slowly`,
      detail: (_target: string, params: ProblemParams) =>
        `Typical answer ${n0(params.p50Ms)} ms (slowest ${n0(params.p95Ms)} ms); the limit is ${n0(params.thresholdMs)} ms.`,
    },
    alerts_failing: {
      title: () => "Telegram alerts aren't being delivered",
      detail: (_target: string, params: ProblemParams) =>
        ALERT_REASON[str(params.reason) as AlertErrorCode] ?? ALERT_REASON_OTHER,
    },
    site_job_failed: {
      title: (target: string) => `A change to site ${target} didn't finish`,
      detail: () => "Open this change to clean up or try again.",
    },
    host_rebooted: {
      title: () => "The phone just restarted",
      detail: (_target: string, params: ProblemParams) =>
        `The phone has been up for ${n0(params.uptimeMin)} min. Check that every service is running.`,
    },
    panel_restarted_unexpectedly: {
      title: () => "The panel stopped unexpectedly",
      detail: () => "The panel wasn't shut down cleanly (Android may have stopped it).",
    },
  } satisfies Record<ProblemCode, { title: unknown; detail: unknown }>,
  /** "{title} · lasted {duration}" (internet has its own sentence). */
  recovered: (title: string, durationSec: number) => `${title} · lasted ${formatDuration(durationSec, "en")}`,
  internetRecovered: (durationSec: number) => `The phone was offline for ${formatDuration(durationSec, "en")}`,
  /** A problem that ended while the panel was not running (PLAN/02 §4.6 step 3). */
  recoveredWhileOffline: (title: string, lastSeenAgoSec: number) =>
    `${title} · recovered while the panel wasn't running (last seen ${formatDuration(lastSeenAgoSec, "en")} ago)`,
});

/** Problem copy in one language: `tProblem` or an overlay typed against it. */
export type ProblemCopy = Messages<typeof tProblem>;

/** The four lines a consumer renders, bound to one copy. */
export function problemText(copy: ProblemCopy) {
  const title = (p: ProblemText): string => copy.codes[p.code].title(p.target, p.params);
  return {
    /** One-line headline of a problem. */
    title,
    /** What it means / what to do, one or two sentences. */
    detail: (p: ProblemText): string => copy.codes[p.code].detail(p.target, p.params),
    /** Recovery line without the "RECOVERED" label. */
    recovered: (p: ProblemText, durationSec: number): string =>
      p.code === "internet_down" ? copy.internetRecovered(durationSec) : copy.recovered(title(p), durationSec),
    /** Recovery line for a problem that ended while the panel was not running. */
    recoveredWhileOffline: (p: ProblemText, lastSeenAgoSec: number): string =>
      copy.recoveredWhileOffline(title(p), lastSeenAgoSec),
  };
}

/** Lines in the page's language (web: English, or Indonesian once the overlay patched `tProblem`). */
export const { title, detail, recovered, recoveredWhileOffline } = problemText(tProblem);
