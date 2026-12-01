const HOST_PORT_ARG = /^(?:[\w.-]+|\[[\da-fA-F:]+\]):(\d{2,5})$/;
const PORT_EQ_ARG = /^--port=(\d{2,5})$/;
const MAX_PORT = 65_535;

/** A TCP port from an env value or argument; null when it is not one. */
export function portOf(raw: unknown): number | null {
  const p = Number(raw);
  return Number.isInteger(p) && p > 0 && p <= MAX_PORT ? p : null;
}

/**
 * Port from app args: `-S 127.0.0.1:8080` (php), `--port 3000`, `--port=3000`, `-p 3000`.
 * TODO(runit-sites): pm2.termux.ts keeps its own copy until PLAN/11 W2 deletes that file.
 */
export function portFromArgs(args: readonly string[]): number | null {
  for (const [i, a] of args.entries()) {
    const m = a.match(HOST_PORT_ARG) ?? a.match(PORT_EQ_ARG);
    const p = portOf(m ? m[1] : a === "--port" || a === "-p" ? args[i + 1] : undefined);
    if (p !== null) return p;
  }
  return null;
}
