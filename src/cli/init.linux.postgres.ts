// Linux init step "postgres": the distro's PostgreSQL service is enabled and the invoking user gets a superuser role
// plus a database of the same name, so `psql` (peer auth over the local socket, as the panel's adapter uses it) works.
import { userInfo } from "node:os";
import { tr } from "./cli.locale";
import { CliExit } from "./cli.output";
import { asRoot } from "./init.linux.root";
import { defineStep, INIT_EXIT, type InitContext, type PlanLine } from "./init.types";

/** OS user names that are safe as an unquoted PostgreSQL identifier and inside a SQL string literal. */
const SAFE_USER = /^[a-z_][a-z0-9_-]{0,62}$/;
const UNIT = "postgresql";

/** What the step found: service enabled and active, role and database of the user present. */
export type LinuxPostgresState = { user: string; service: boolean; role: boolean; db: boolean };

/** `psql -tAc <sql>` as the postgres OS user; stdout trimmed ("" when psql fails, e.g. server down). */
async function query(ctx: InitContext, sql: string): Promise<string> {
  const r = await asRoot(ctx.host, "runuser", ["-u", "postgres", "--", "psql", "-X", "-tAc", sql]);
  return r.code === 0 ? r.stdout.trim() : "";
}

const fail = (what: string, code: number) =>
  new CliExit(
    INIT_EXIT.failed,
    tr(`${what} failed (code ${code}).`, `${what} gagal (kode ${code}).`),
    tr("see the message above; panel docs packages", "lihat pesan di atas; panel docs packages"),
  );

/** Step "postgres" for Linux. */
export const linuxPostgresStep = defineStep<LinuxPostgresState>({
  id: "postgres",
  async detect(ctx) {
    const user = userInfo().username;
    if (!SAFE_USER.test(user))
      throw new CliExit(
        INIT_EXIT.failed,
        tr(
          `The user name "${user}" cannot be a PostgreSQL role name here.`,
          `Nama pengguna "${user}" tidak bisa jadi nama role PostgreSQL di sini.`,
        ),
        tr(
          "run init as a user with a plain lowercase name",
          "jalankan init sebagai pengguna dengan nama huruf kecil biasa",
        ),
      );
    const active = (await ctx.host.exec("systemctl", ["is-active", UNIT])).code === 0;
    const enabled = (await ctx.host.exec("systemctl", ["is-enabled", UNIT])).code === 0;
    return {
      user,
      service: active && enabled,
      role: active && (await query(ctx, `SELECT 1 FROM pg_roles WHERE rolname='${user}'`)) === "1",
      db: active && (await query(ctx, `SELECT 1 FROM pg_database WHERE datname='${user}'`)) === "1",
    };
  },
  plan(_ctx, s): PlanLine[] {
    const lines: PlanLine[] = [];
    if (!s.service)
      lines.push({
        kind: "action",
        text: tr("Enabling and starting PostgreSQL (systemd)", "Mengaktifkan dan menyalakan PostgreSQL (systemd)"),
      });
    if (!s.role)
      lines.push({
        kind: "action",
        text: tr(`Creating the PostgreSQL superuser role "${s.user}"`, `Membuat role superuser PostgreSQL "${s.user}"`),
      });
    if (!s.db)
      lines.push({
        kind: "action",
        text: tr(`Creating the database "${s.user}"`, `Membuat database "${s.user}"`),
      });
    return lines;
  },
  async apply(ctx, s) {
    if (!s.service) {
      const r = await asRoot(ctx.host, "systemctl", ["enable", "--now", UNIT]);
      if (r.code !== 0) throw fail(`systemctl enable --now ${UNIT}`, r.code);
    }
    // `-u postgres`: peer auth maps the OS user postgres to the superuser role postgres
    const asPg = (tool: string, args: string[]) => asRoot(ctx.host, "runuser", ["-u", "postgres", "--", tool, ...args]);
    if (!s.role) {
      const r = await asPg("createuser", ["--superuser", s.user]);
      if (r.code !== 0) throw fail(`createuser ${s.user}`, r.code);
    }
    if (!s.db) {
      const r = await asPg("createdb", ["-O", s.user, s.user]);
      if (r.code !== 0) throw fail(`createdb ${s.user}`, r.code);
    }
    ctx.out.check("ok", tr("PostgreSQL is running", "PostgreSQL berjalan"));
  },
});
