# Android settings that keep the server alive

Android likes to stop apps in the background. The settings below keep Termux, the panel and
your sites running while the screen is off and after the phone restarts.

## 1. Install Termux from the right source

Install Termux (`com.termux`) from F-Droid or GitHub (github.com/termux/termux-app/releases).
The Play Store version is outdated and not supported. Termux:Boot and Termux:API must come from
the same source as Termux, because their signatures must match. Do not mix F-Droid and GitHub.

## 2. Termux:Boot (starts the services when the phone boots)

1. Install the Termux:Boot app (`com.termux.boot`).
2. Open Termux:Boot once from the app drawer: until then Android does not run its scripts.
3. `panel init` writes `~/.termux/boot/panel-termux`: on every boot it logs one line to
   `$PREFIX/var/log/panel-boot.log`, then starts runit and the watchdog, each time-limited.
   No line after a restart (`panel doctor` warns): step 2 or section 4 is missing.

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

## 6. Child process restrictions (Android 12 and later, required)

Android 12+ kills Termux's child processes (sshd, your sites, runit) unless this is turned off.
While it is on, the panel shows a banner, marks it in Setup, `panel doctor` and `panel init`, and
refuses new sites, adopting and the first deploy (409). Everything else keeps working.

1. Settings → About phone: tap Build number 7 times (Xiaomi/POCO/HyperOS: tap OS version).
2. Settings → System → Developer options → turn on "Disable child process restrictions".
3. In the panel press "Check again". The banner goes away once it is on.

On Android 12 and 13 adb also works, but the panel cannot see it: run this, then a super admin
presses "I turned it on with adb" (it lapses after an OS update). From Android 14, only step 2.

```
adb shell "/system/bin/device_config set_sync_disabled_for_tests persistent"
adb shell "/system/bin/device_config put activity_manager max_phantom_processes 2147483647"
```

## 7. Services running without runit

When it is off, Android can kill runit's own processes (runsvdir, a service's runsv) while the
services keep running. `panel doctor` then shows "Services run without runit".

Do not start runit by hand then: a new runsvdir starts a second copy of each service, which fails
and restarts forever. Every new Termux session or interactive ssh login does that too.
`panel init` refuses to run until this is fixed. The safe fix:

1. Do section 6, and set Termux, Termux:Boot and Termux:API to Unrestricted battery with Autostart
   on (section 4).
2. Until the reboot, do not open new Termux sessions or interactive ssh logins.
3. Reboot the phone. The Termux:Boot script starts every service under runit again.

Check everything at once: `panel doctor`.
