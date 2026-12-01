import { type AndroidAdapter, SystemError } from "./system.types";

/** SDK 36 with the setting on: the demo and every test that does not care are never blocked. */
export const FAKE_ANDROID_PROPS: Record<string, string> = {
  "ro.build.version.sdk": "36",
  "ro.build.fingerprint": "fake/panel/fake:16/BP1A/1:user/release-keys",
  "persist.sys.fflag.override.settings_enable_monitor_phantom_procs": "false",
};

/** Fake Android whose properties tests change through `props`; `failing` makes every `getprop` throw. */
export type FakeAndroid = AndroidAdapter & { props: Record<string, string>; failing: boolean };

/** In-memory properties (override `props` per key); never cached. */
export function createFakeAndroid(props: Record<string, string> = {}): FakeAndroid {
  const fake: FakeAndroid = {
    cacheMs: 0,
    props: { ...FAKE_ANDROID_PROPS, ...props },
    failing: false,
    async getprop(name) {
      if (fake.failing) throw new SystemError(`getprop ${name}: fake failure`);
      return fake.props[name] ?? "";
    },
  };
  return fake;
}
