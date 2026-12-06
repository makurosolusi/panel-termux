# panel-termux

- Everything that touches the phone lives in this repo: the panel, the CLI (`panel init`, `panel doctor`, …), the boot script, the watchdog, the runit templates (`deploy/`) and the guides `panel init` writes on the phone (`deploy/phone/`).
- `panel init` is the only installer. The separate `server-termux` repo is archived: do not change it or port fixes to it.
- Stack: Bun + TypeScript. Gates: `bun test`, `bun run typecheck`, `bun run lint`, `bun run build:local`, `bun run bundle:check`.
