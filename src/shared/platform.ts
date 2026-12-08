/** Which OS family this binary targets: Termux on Android, or plain Debian/Ubuntu Linux with systemd. */
export type Platform = "termux" | "linux";

/**
 * Platform embedded at build (`scripts/build.ts` define); "termux" for `bun test`, dev and local builds. A build
 * constant, never runtime detection, so an env var cannot flip what the binary trusts.
 */
export const BUILD_PLATFORM: Platform = typeof __PANEL_PLATFORM__ === "string" ? __PANEL_PLATFORM__ : "termux";

/** True only in the Docker image (linux build + PANEL_CONTAINER=1, set by the Dockerfile). */
export function isContainer(
  platform: Platform = BUILD_PLATFORM,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return platform === "linux" && env.PANEL_CONTAINER === "1";
}
