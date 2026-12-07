import type { PostgresMetrics } from "../../shared/metrics.types";
import type {
  App,
  ControlAction,
  DatabaseInfo,
  DeviceInfo,
  PanelMode,
  Service,
  ServiceState,
} from "../../shared/panel.types";
import type { SiteRefusedReason } from "../../shared/site.types";
import type { OfflineClients } from "./external.clients";
import type { ProcStat, PromSample } from "./metrics.parse";

/** Service as the supervisor sees it; the panel adds `protected` and `lockout`. */
export type RunitService = Omit<Service, "protected" | "lockout">;

/**
 * One service's runsv state read from `supervise/stat` + `supervise/pid` (no `sv` spawn). `uptimeSec` (from
 * `supervise/status`) is present only while the service runs and the status file is readable. For `unsupervised`
 * (runsv gone), `pid` is the one in `supervise/pid` while that process is still alive: an orphan without runsv.
 * `wantUp` (runsv's target, status byte 17) is present only while a runsv keeps the status file.
 */
export type SuperviseState = { state: ServiceState; pid: number | null; uptimeSec?: number; wantUp?: boolean };

/** `start` options: `removeDown` deletes `<svdir>/<name>/down` first, so the service also starts after a reboot. */
export type RunitControlOptions = { removeDown?: boolean };

/** One cloudflared ingress rule with a hostname (the catch-all rule is dropped). */
export type IngressRule = { hostname: string; service: string; port: number | null };

/** Result of one HTTPS GET to a hostname; status null = network error/timeout. */
export type ProbeResult = { status: number | null; ms: number | null };

/** Thrown by adapters when a system command fails; message names the operation, never secrets. */
export class SystemError extends Error {}

export type { SiteRefusedReason } from "../../shared/site.types";

/**
 * A site change refused. Normally before anything was changed; `unsupervised` and `pm2_present` are checked again on
 * the way and stop reports `tools_missing` after the service is down, so the site may then already be stopped, or
 * (load) its service folder written with `down`.
 */
export class SiteRefusedError extends SystemError {
  constructor(
    readonly reason: SiteRefusedReason,
    /** runit service name, `site-<name>`. */
    readonly service: string,
    detail?: string,
  ) {
    super(`${service}: ${REFUSED_TEXT[reason]}${detail ? `; ${detail}` : ""}`);
  }
}
const REFUSED_TEXT: Record<SiteRefusedReason, string> = {
  unsupervised: "no runsv supervises this service",
  pm2_present: "runit service pm2 is not down, refusing to start a second copy",
  foreign_service: "the service was not made by the panel, refusing to touch it",
  tools_missing:
    "flock or setsid is missing, install the package util-linux (Termux: pkg install util-linux; Linux: apt install util-linux)",
};

/** What a site's runit service is and runs, with internal fields; never sent to clients as-is. */
export type AppProc = App & {
  cwd: string | null;
  /** The program of the apps.json entry (script or interpreter), absolute. */
  execPath: string | null;
  args: string[];
  /** Epoch ms of the last (re)start. */
  startedAtMs: number | null;
};

/** Public view of a process (drops paths, script and args). */
export const toApp = ({ cwd: _c, execPath: _x, args: _a, startedAtMs: _s, ...app }: AppProc): App => app;

/** runit services under $PREFIX/var/service. `control`/`readLog` return null for an unknown service. */
export interface RunitAdapter {
  list(): Promise<RunitService[]>;
  /** runsv state of one service from its `supervise/` files; null when the service does not exist. */
  supervise(name: string): Promise<SuperviseState | null>;
  control(name: string, action: ControlAction, opts?: RunitControlOptions): Promise<RunitService | null>;
  readLog(name: string, lines: number): Promise<string[] | null>;
}

/**
 * Sites as runit services `site-<name>` generated from apps.json. `control`/`readLog` return null for an unknown site,
 * `load` for one without an entry. Changes throw SiteRefusedError when they must not happen.
 */
export interface AppsAdapter {
  list(): Promise<App[]>;
  /** Same processes with internal fields (cwd, script) for server-side checks. */
  procs(): Promise<AppProc[]>;
  control(name: string, action: ControlAction): Promise<App | null>;
  readLog(name: string, lines: number): Promise<string[] | null>;
  /** Stops the service and deletes it; false when there is none. */
  remove(name: string): Promise<boolean>;
  /** Writes or refreshes the service from apps.json and starts it; `fresh` = with a new process even if unchanged. */
  load(name: string, fresh?: boolean): Promise<App | null>;
  /** Why a change to this site would be refused now (checked before a job starts); null = it would not. */
  refusal(name: string): SiteRefusedReason | null;
  /** Why no site can be started on this phone now. */
  supervisor(): "no_runsvdir" | "pm2_present" | "tools_missing" | null;
}

/** Thrown by `routeDns` when cloudflared created/found the CNAME under another name (cert.pem of another zone). */
export class DnsWrongZoneError extends SystemError {
  constructor(readonly fqdn: string) {
    super(`cloudflared routed ${fqdn} instead of the requested hostname`);
  }
}

/**
 * Thrown by `routeDns` without `overwrite` when the hostname already has a DNS record for another target (C19).
 * cloudflared does not say which target, so the old one is unknown here.
 */
export class DnsRecordExistsError extends SystemError {
  constructor(readonly hostname: string) {
    super(`cloudflared route dns ${hostname}: a DNS record for this hostname already exists`);
  }
}

/** `routeDns` outcome: `created` = new CNAME, false = it already pointed at this tunnel. */
export type RouteDnsResult = { created: boolean };

/** `routeDns` options: `overwrite` = `--overwrite-dns` (only `panel init` after a TTY yes, C19; site jobs never). */
export type RouteDnsOptions = { overwrite?: boolean };

/** cloudflared ingress config and reachability of its hostnames. */
export interface CloudflaredAdapter {
  /** Path of the live config.yml (read by listIngress, edited by site jobs). */
  readonly configPath: string;
  listIngress(): Promise<IngressRule[]>;
  probe(hostname: string): Promise<ProbeResult>;
  /** `cloudflared tunnel --config <path> ingress validate` on a candidate config file. */
  validate(path: string): Promise<{ ok: boolean; message: string }>;
  /**
   * `cloudflared tunnel route dns <tunnel> <hostname>` (uses ~/.cloudflared/cert.pem; `--overwrite-dns` only with
   * `overwrite`). Throws DnsWrongZoneError when the reported name differs from `hostname`, DnsRecordExistsError when
   * another record has the name (no overwrite), SystemError on any other failure.
   */
  routeDns(tunnel: string, hostname: string, opts?: RouteDnsOptions): Promise<RouteDnsResult>;
}

/** Local PostgreSQL databases. Names passed to create/drop must match SQL_IDENT_RE. */
export interface PostgresAdapter {
  listDatabases(): Promise<DatabaseInfo[]>;
  /** Creates LOGIN role `name` with `password` and database `name` owned by it. */
  createRoleAndDatabase(name: string, password: string): Promise<void>;
  /** Drops database and role `name` (IF EXISTS, terminating connections). */
  dropRoleAndDatabase(name: string): Promise<void>;
  /** `pg_dump -Fc` of database `name` into `file` (read-only for the database). */
  dump(name: string, file: string): Promise<void>;
  /** `pg_dumpall --globals-only -w -f file` (roles incl. password hashes, tablespaces). */
  dumpGlobals(file: string): Promise<void>;
  /** `pg_restore --list file`: throws when the dump is unreadable. */
  verifyDump(file: string): Promise<void>;
  /** `show server_version`, e.g. "18.7". */
  serverVersion(): Promise<string>;
  /** createdb -O owner target; pg_restore --no-owner --role=owner --exit-on-error -d target; count tables. */
  restoreInto(file: string, target: string, owner: string): Promise<{ tableCount: number }>;
  /** DROP DATABASE IF EXISTS … WITH (FORCE); the role is never touched. */
  dropDatabase(name: string): Promise<void>;
  /** 0.9.0: sizes, connections and long-running query ages (≥ `longQuerySec`; never query text). */
  stats(longQuerySec: number): Promise<PostgresMetrics>;
}

/** gzip tar archives of explicit entries (exclusions are done by choosing entries, never --exclude: PLAN/04 K20). */
export interface ArchiveAdapter {
  /** tar -czf file -C dir <entries…> (no --exclude). tar exit 1 = warning "file_changed". */
  create(file: string, dir: string, entries: string[]): Promise<{ warning: "file_changed" | null }>;
  /** tar -tzf: throws when the archive is unreadable. */
  list(file: string): Promise<void>;
}

/** Site role/database identifier: lowercase, starts with a letter (no quoting surprises in psql). */
export const SQL_IDENT_RE = /^[a-z][a-z0-9_]{0,62}$/;

/** Local TCP probing (/proc/net/tcp is EACCES on Android, so we try to connect). */
export interface NetAdapter {
  /** Whether something accepts TCP connections on 127.0.0.1:`port`. */
  isListening(port: number): Promise<boolean>;
  /** HTTP status of `GET http://127.0.0.1:<port><path>` (optional `Host` header); null on network error/timeout. */
  httpStatus(port: number, path?: string, timeoutMs?: number, host?: string): Promise<number | null>;
}

/** Device metrics (battery, memory, disk, load, uptime). */
export interface DeviceAdapter {
  read(): Promise<DeviceInfo>;
}

/** 0.9.0 raw metric reads readable on Android; each throws SystemError when its source is unreadable. */
export interface MetricsAdapter {
  /** Per-core clock (cpufreq), core 0 first. */
  cpuFreqs(): Promise<{ curMhz: number | null; maxMhz: number | null }[]>;
  /** Own processes (Android shows only these in /proc). */
  procs(): Promise<ProcStat[]>;
  /** Samples of cloudflared's --metrics endpoint. */
  tunnel(): Promise<PromSample[]>;
}

/** Android system properties (`getprop`); asking fails with SystemError when the phone cannot answer. */
export interface AndroidAdapter {
  /** Trimmed value of property `name` ("" when unset). */
  getprop(name: string): Promise<string>;
  /** How long a reader may reuse one answer; 0 = never (fakes, so a test sees its change at once). */
  readonly cacheMs: number;
}

/** All adapters of one mode. */
export type SystemAdapters = {
  mode: PanelMode;
  /** HOME the site files live under (`~` in sites.dir, ~/.cloudflared); a temp sandbox in fake mode. */
  home: string;
  /** Termux `$PREFIX` to read service files under; the fake's sandbox `<home>/usr`, absent = termuxPrefix(). */
  prefix?: string;
  /** runit var folder (service, log); absent = `<prefix>/var`. Linux mode: `~/panel/var`. */
  varDir?: string;
  net: NetAdapter;
  runit: RunitAdapter;
  apps: AppsAdapter;
  cloudflared: CloudflaredAdapter;
  postgres: PostgresAdapter;
  device: DeviceAdapter;
  android: AndroidAdapter;
  archive: ArchiveAdapter;
  /** 0.9.0; absent = every detailed metric is unavailable. */
  metrics?: MetricsAdapter;
  /** Offline S3/Telegram/DNS fakes; set only in the panel's own fake mode (D-W9-4), absent = real clients. */
  offline?: OfflineClients;
};
