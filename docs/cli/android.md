# Android settings that keep the server alive

Android likes to stop apps in the background. The settings below keep Termux, the panel and
your sites running while the screen is off and after the phone restarts.

## 1. Install Termux from the right source

Install Termux (`com.termux`) from F-Droid or GitHub (github.com/termux/termux-app/releases).
The Play Store version is outdated and not supported. Termux:Boot and Termux:API must come from
the same source as Termux, because their signatures must match. Do not mix F-Droid and GitHub.

## 2. Termux:Boot (starts the services when the phone boots)

1. Install the Termux:Boot app (`com.termux.boot`).
2. Open Termux:Boot once from the app drawer. Android does not run it after a restart until it
   has been opened once.
3. `panel init` writes the script `~/.termux/boot/panel-termux`, which runs every time the
   phone starts: it calls `termux-wake-lock` and starts the runit services (`termux-services`).

## 3. Termux:API (battery, wake-lock, opening links)

1. Install the Termux:API app (`com.termux.api`).
2. `panel init` installs the `termux-api` package (by hand: `pkg install termux-api`).
3. Try it: `termux-battery-status`. If it prints JSON, it is connected.

## 4. Unrestricted battery

Settings → Apps → Termux → Battery → choose Unrestricted (the menu name differs per brand:
"Unrestricted", "Not optimized", "No restrictions"). Repeat for Termux:Boot and Termux:API.
On Xiaomi/POCO phones, also turn on Autostart for all three.

## 5. Wake-lock

`termux-wake-lock` keeps the CPU running while the screen is off. The first time, the phone asks
about battery permission: choose Allow. The Termux notification then shows "wake lock held".
To release it: `termux-wake-unlock`.

## 6. Child process limit (Android 12 and later)

Android 12+ stops child processes when there are too many, and pm2 with several sites easily
goes past that limit.

- Android 14 and later: Developer options → turn on "Disable child process restrictions".
- Android 12 and 13: from a computer with adb, run:

```
adb shell "/system/bin/device_config set_sync_disabled_for_tests persistent"
adb shell "/system/bin/device_config put activity_manager max_phantom_processes 2147483647"
```

## 7. Services running without runit

When this limit is on, Android can kill runit's own processes (runsvdir and a service's runsv)
while the services they started keep running. `panel doctor` then shows
"Services run without runit" and the panel shows "Service … runs without runit".

Do not start runit by hand in this state: a new runsvdir starts a second copy of each service,
which fails right away (port 8022, `postmaster.pid` or the agent socket is still in use) and
restarts forever. Every new Termux session or interactive ssh login does that too, because
`$PREFIX/etc/profile.d/start-services.sh` runs `service-daemon start`. `panel init` refuses to
run until this is fixed.

The safe fix:

1. Turn on "Disable child process restrictions" (above), and set Termux, Termux:Boot and
   Termux:API to Unrestricted battery with Autostart on (section 4).
2. Until the reboot, do not open new Termux sessions or interactive ssh logins.
3. Reboot the phone. The Termux:Boot script starts every service under runit again.

Check everything at once: `panel doctor`.
