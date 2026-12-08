import type { FixBlockReason, FixErrorCode, FixFile } from "@/shared/fix.types";
import { msg } from "@/shared/i18n";
import type { IntegrationCheckKey, JobParams, SiteRefusedReason } from "@/shared/site.types";

/** Copy that may interpolate server params (`{path}`, `{count}` …). */
type Copy = string | ((p: JobParams) => string);
type CheckCopy = { ok: Copy; warning?: Copy; error?: Copy };
const s = (v: JobParams[string] | undefined) => String(v ?? "");

/** "blog", "blog and shop", "blog, shop, and api" (the conjunction follows the locale via `tSiteSetup.names.and`). */
export function joinNames(names: readonly string[]): string {
  const and = tSiteSetup.names.and;
  if (names.length <= 1) return names.join("");
  if (names.length === 2) return `${names[0]} ${and} ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, ${and} ${names.at(-1)}`;
}

/** UI strings of the Setup card on /panel/sites (PLAN/03 §5.1, PLAN/06 §4.2); part of `tSite.setup`. */
export const tSiteSetup = msg("site.setup", {
  /** Word of `joinNames`. */
  names: { and: "and" },
  title: "Setup",
  description:
    "The panel runs every site as its own runit service, so each one restarts by itself and starts again after the phone restarts.",
  checklist: "Check results",
  recheck: "Check again",
  checking: "Checking…",
  checkedAt: (ago: string) => `Checked ${ago}`,
  readyLine: "The panel is ready to run your sites.",
  stillFailing: (n: number) => (n === 1 ? "1 item still needs fixing." : `${n} items still need fixing.`),
  allOk: "Required checks passed. The panel can run your sites.",
  tokenLink: "Set the token in Settings",
  adoptTitle: "Sites already running",
  adoptBody: (n: number) =>
    n === 1
      ? "1 domain already points to an app on this phone but isn't recorded yet. Adopt it to deploy from the panel."
      : `${n} domains already point to apps on this phone but aren't recorded yet. Adopt them to deploy from the panel.`,
  adoptLink: "See domains not managed yet",
  checks: {
    sites_dir: {
      ok: "Sites folder exists",
      error: (p) =>
        `The folder ${s(p.path)} doesn't exist yet. Press Fix to let the panel create it, or change the sites folder in Settings.`,
    },
    apps_json: {
      ok: "apps.json can be read",
      error: (p) =>
        p.reason === "invalid"
          ? "apps.json is broken (not a JSON list, or an entry has a key the panel doesn't know). Press Fix to let the panel rebuild it."
          : "apps.json doesn't exist yet. Press Check again and the panel creates it.",
    },
    supervisor: {
      ok: "The site supervisor (runit) is running",
      error: (p) =>
        p.reason === "pm2_present"
          ? "The old pm2 service is still running, so sites can't start. Stop it in Termux with `panel service stop pm2`, then check again."
          : p.reason === "tools_missing"
            ? "`flock` or `setsid` isn't installed, so the panel can't run sites safely. In Termux run `pkg install util-linux`, then check again."
            : "The runit supervisor isn't running, so sites can't start or stay up. Reboot the phone so Termux:Boot starts it, then check again.",
    },
    apps_entries_runnable: {
      ok: "Every site in apps.json has a binary",
      warning: (p) =>
        `Sites in apps.json without a binary yet: ${s(p.count)}. They stay stopped until they are deployed.`,
      error: (p) => `Sites in apps.json without a binary yet: ${s(p.count)}. They can't start until they are deployed.`,
    },
    tunnel: {
      ok: "cloudflared tunnel found",
      error: "No cloudflared tunnel found. Check ~/.cloudflared/config.yml on the phone, then check again.",
    },
    child_process_restrictions: {
      ok: (p) =>
        p.confirmed
          ? "Disable child process restrictions confirmed by hand for this Android build"
          : "Android's child process restrictions are off (Disable child process restrictions is on)",
      warning:
        "Couldn't read Android's child process setting. Make sure Developer options → Disable child process restrictions is on.",
      error:
        "Developer options → Disable child process restrictions is off, so Android can kill sshd, your sites and runit. Required: new sites can't be created or deployed until it is on.",
    },
    cloudflare_token: {
      ok: "Cloudflare API token is set",
      warning: "No Cloudflare API token set (optional). Without a token, create DNS records for new domains by hand.",
    },
  } satisfies Record<IntegrationCheckKey, CheckCopy>,
  notReady: "The panel isn't ready to run sites yet.",
  notReadyLink: "Finish setup on the Sites page",
  fix: "Fix",
  fixAll: (n: number) => `Fix all (${n})`,
  fixLabel: (what: string) => `Fix: ${what}`,
  dialog: {
    sites_dir_create: {
      title: "Create the sites folder?",
      body: (dir: string) => `The panel creates the folder \`${dir}\` for your sites, along with \`apps.json\`.`,
    },
    apps_json_rebuild: {
      title: "Rebuild apps.json?",
      body: (apps: readonly string[], fromBackup: boolean) =>
        fromBackup
          ? "`apps.json` is broken, so the panel restores it from its last good copy, `apps.json.bak`. Adopted sites stay in the list."
          : apps.length
            ? `\`apps.json\` is broken, so the panel rewrites it from the panel's site list: ${joinNames(apps)}. Adopted sites that were only in the old file aren't added back.`
            : "`apps.json` is broken, so the panel rewrites it from the panel's site list. No site is ready to run yet, so the list is empty.",
    },
    backupNote: "A copy of the old file is kept, so you can undo this change.",
    showDiff: "Show the file changes",
    loading: "Preparing the preview…",
    apply: "Apply",
    cancel: "Cancel",
    applying: "Applying…",
  },
  dialogAll: { title: (n: number) => (n === 1 ? "Fix 1 item?" : `Fix ${n} items at once?`) },
  diff: {
    label: (path: string) => `Changes to ${path}`,
    added: "added",
    removed: "removed",
  },
  done: "Fixed. The checks ran again.",
  doneAll: (n: number) => `${n} ${n === 1 ? "item" : "items"} fixed. The checks ran again.`,
  more: "Changes by the panel",
  lastFix: {
    apps_json: (ago: string) => `The panel rebuilt apps.json ${ago}.`,
  } satisfies Record<FixFile, (ago: string) => string>,
  lastFixSites: (sites: readonly string[]) => `Sites: ${joinNames(sites)}.`,
  undoAction: "Undo change",
  undoLabel: {
    apps_json: "Undo the change to apps.json",
  } satisfies Record<FixFile, string>,
  undoTitle: (at: string) => `Restore the file to its version from ${at}?`,
  undoBody: {
    apps_json: "`apps.json` goes back to its old, broken content.",
    appsJsonSites: (sites: readonly string[]) =>
      `\`apps.json\` goes back to its old, broken content, so ${joinNames(sites)} can't start again after the phone restarts. Nothing stops right now.`,
  },
  undoChanged: "The file was changed again after the fix. Restoring the old version discards that change.",
  undoForce: "Restore anyway",
  undone: "Change undone.",
  /** Why the panel refused to start, stop or change a site (SiteRefusedReason); also the toast, job and deploy text. */
  refused: {
    unsupervised:
      "The site supervisor (runit) isn't running for this site, so the panel can't control it. Reboot the phone so Termux:Boot starts runit again, then try again.",
    pm2_present:
      "The old pm2 service is still running, so sites can't start. Stop it in Termux with `panel service stop pm2`, then try again. `panel docs pm2` explains the move.",
    foreign_service:
      "A runit service with this site's name (`site-…`) exists that the panel didn't create, so it was left alone. Rename the site or remove that service folder by hand.",
    tools_missing:
      "`flock` or `setsid` isn't installed, so the panel can't run sites safely. In Termux run `pkg install util-linux`, then try again.",
  } satisfies Record<SiteRefusedReason, string>,
  errors: {
    busy: "A site change or backup is running. Try again once it finishes.",
    changed: "The file changed since the preview was made. Review the changes again.",
    changed_during_fix: "The file is being edited on the phone. Close the editor, then try again.",
    changed_since: "The file was changed again after the fix. Restoring the old version discards that change.",
    not_fixable: "The panel can't fix this automatically. Fix it by hand in Termux, then check again.",
    disk_full: "The phone's storage is full, so the file wasn't changed.",
    not_writable: "The panel has no permission to change this file, so it wasn't changed.",
    not_found: "The copy of the old file is gone, so the change can't be undone.",
  } satisfies Record<FixErrorCode, string>,
  unfixable: {
    sites_dir_outside_home: "The sites folder is outside the Termux home folder, so the panel doesn't create it.",
  } satisfies Record<FixBlockReason, string>,
  unfixableSuffix: "Create it by hand in Termux, then check again.",
  unfixableElsewhere: "Fix it by hand in Termux, then check again on the Setup card.",
} as const);
