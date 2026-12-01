# Moving the sites from pm2 to runit

This version runs every site as its own runit service (`site-<name>`). pm2 is gone. While
`$PREFIX/var/service/pm2` exists without a `down` file, `panel init` stops before it changes
anything and the panel starts no site, so a site never runs twice.

Move once, over ssh or in Termux:

    panel move-sites            # the plan only; nothing changes
    panel move-sites --apply

`--apply` does this, in order:

1. Backs up apps.json, ecosystem.config.js, the pm2 json files and the pm2 run script to
   `~/panel/move-sites-backup`.
2. Converts the ecosystem. Only name, cwd, script, args, env and `interpreter: "none"` carry
   over (exp_backoff_restart_delay is dropped). Any other key stops the move and is named;
   no value is ever printed.
3. Writes `down` for pm2 and stops it through runit (the pm2 command is never run, so a hung
   pm2 does not matter). It goes on only when no pm2 process is left, its sockets refuse
   connections and every site port is free.
4. Writes apps.json (mode 600), starts the services and checks that each one runs with one
   stable process for 30 seconds.

Any failure rolls everything back by itself. After a cut-off move run
`panel move-sites --rollback`: the sites stop, their ports are checked, apps.json is restored
and pm2 starts again.

After a day without problems, remove pm2 for good (each line on its own, in Termux):

    sv exit pm2
    rm -rf $PREFIX/var/service/pm2
    npm uninstall -g pm2
    rm -rf ~/.pm2 ~/sites/ecosystem.config.js
    rm -rf ~/panel/move-sites-backup ~/panel/move-sites-backup.rolled-back

The backup holds your env values, so delete it too. Node.js is not needed any more; remove it only
if nothing else of yours uses it: `pkg uninstall nodejs-lts`. Do not remove the pm2 folder before
`sv exit pm2` has returned, and never while the move is not finished.
