import { msg } from "@/shared/i18n";

/** UI strings of the "Disable child process restrictions" requirement (banner, guide dialog, blocked buttons). */
export const tAndroid = msg("android", {
  banner: {
    title: "Android can kill your server at any time",
    body: "Developer options → Disable child process restrictions is off. Without it Android stops sshd, pm2 and runit, and your sites go down. New sites can't be created or deployed until it is on.",
    guide: "Show the steps",
    recheck: "Check again",
    checking: "Checking…",
    passed: "Check passed: child process restrictions are off.",
    stillOff: "Still off. Turn it on in Developer options, then check again.",
  },
  guide: {
    title: "Turn off Android's child process restrictions",
    description: "One time per phone. Do it on the phone itself, then press Check again.",
    steps: [
      "Open Settings → About phone and tap Build number 7 times. On Xiaomi, POCO or HyperOS tap OS version 7 times instead.",
      "Enter your screen lock when asked. Android says you are now a developer.",
      "Open Developer options (Settings → System, or Settings → Additional settings on Xiaomi).",
      'Find "Disable child process restrictions" and turn it on.',
      "Come back here and press Check again. This banner disappears by itself once the setting is on.",
    ],
    afterUpdate: "An Android update can turn it off again. The panel notices and shows this banner again.",
    confirmTitle: "Used adb instead?",
    confirmBody:
      "On Android 12 and 13 the setting can also be changed with adb (device_config), which the panel can't see. If you did that, confirm it here. The confirmation lapses after an Android update.",
    confirm: "I turned it on with adb",
    confirmed: "Confirmed for this Android build.",
    close: "Close",
  },
  blocked: "Turn on Disable child process restrictions first (Android Developer options).",
  errorCodes: {
    child_process_restrictions_required:
      "Android would kill this site's processes. Turn on Developer options → Disable child process restrictions (the Sites page shows the steps), press Check again, then retry.",
    not_confirmable:
      "A manual confirmation only works on Android 12 and 13 while the check fails. On Android 14 and newer the setting itself must be on.",
    fingerprint_unknown: "The phone did not report its Android build, so it can't be confirmed by hand.",
  },
});
