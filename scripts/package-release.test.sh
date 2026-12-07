#!/bin/sh
# Test of package-release.sh: packs a fake binary, checks the raw binary asset, the compat tarball, install.sh and checksums.
# Run: sh scripts/package-release.test.sh
set -eu
export LC_ALL=C  # stable sort order for the asset/file lists

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
# macOS without coreutils has shasum only.
if ! command -v sha256sum >/dev/null 2>&1; then
  printf '#!/bin/sh\nexec shasum -a 256 "$@"\n' >"$T/bin/sha256sum"
  chmod 755 "$T/bin/sha256sum"
fi
PATH="$T/bin:$PATH"

fail() { echo "FAIL: $*" >&2; exit 1; }
TAG=v9.9.9-test
OUT="$T/out"
printf 'fake-binary' >"$T/panel-android-arm64"

sh "$HERE/package-release.sh" "$T/panel-android-arm64" "$OUT" "$TAG" >"$T/log" 2>&1 || { cat "$T/log"; fail "package-release.sh failed"; }

# 1. Exactly the four fixed asset names; `panel` is the raw binary, executable.
[ "$(cd "$OUT" && ls | sort | tr '\n' ' ')" = "SHA256SUMS install.sh panel panel-termux-android-arm64.tar.gz " ] ||
  fail "unexpected assets: $(ls "$OUT")"
cmp -s "$OUT/panel" "$T/panel-android-arm64" || fail "panel asset differs from the binary"
[ -x "$OUT/panel" ] || fail "panel asset not executable"

# 2. Tarball (compat for install.sh <= 0.5.0): binary, generated install-phone.sh, VERSION.
tar -tzf "$OUT/panel-termux-android-arm64.tar.gz" | sort >"$T/list"
printf '%s\n' VERSION panel-android-arm64 scripts/install-phone.sh | sort >"$T/want"
cmp -s "$T/list" "$T/want" || { diff "$T/want" "$T/list" || true; fail "tarball file list"; }
mkdir "$T/x"
tar -xzf "$OUT/panel-termux-android-arm64.tar.gz" -C "$T/x"
[ "$(cat "$T/x/panel-android-arm64")" = fake-binary ] || fail "binary content"
[ "$(cat "$T/x/VERSION")" = "$TAG" ] || fail "VERSION"
# The generated install-phone.sh execs `<binary> init <args>` the way install.sh <= 0.5.0 calls it.
printf '#!/bin/sh\necho "args=$*" >"%s"\nexit 3\n' "$T/called" >"$T/x/stub"
chmod 755 "$T/x/stub"
rc=0
(cd "$T/x" && sh scripts/install-phone.sh ./stub --yes </dev/null >/dev/null 2>&1) || rc=$?
[ "$rc" = 3 ] || fail "generated install-phone.sh exit code $rc, want 3"
[ "$(cat "$T/called")" = "args=init --yes" ] || fail "generated install-phone.sh args: $(cat "$T/called")"

# 3. install.sh = install-release.sh with only the default version baked in.
grep -q "^PANEL_VERSION_DEFAULT=\"$TAG\"\$" "$OUT/install.sh" || fail "version not baked into install.sh"
[ "$(diff "$REPO/scripts/install-release.sh" "$OUT/install.sh" | grep -c '^[<>]')" = 2 ] || fail "install.sh changed more than one line"

# 4. SHA256SUMS covers every other asset and verifies.
[ "$(awk '{ print $2 }' "$OUT/SHA256SUMS" | sort | tr '\n' ' ')" = "install.sh panel panel-termux-android-arm64.tar.gz " ] ||
  fail "SHA256SUMS entries"
(cd "$OUT" && sha256sum -c SHA256SUMS >/dev/null) || fail "SHA256SUMS does not verify"

# 4b. Plain-Linux binaries next to the input binary are shipped and checksummed too; none present = nothing extra.
mkdir "$T/lx"
cp "$T/panel-android-arm64" "$T/lx/panel-android-arm64"
printf 'linux-arm' >"$T/lx/panel-linux-arm64"
printf 'linux-x64' >"$T/lx/panel-linux-x64"
sh "$HERE/package-release.sh" "$T/lx/panel-android-arm64" "$T/out-lx" "$TAG" >"$T/log2" 2>&1 || { cat "$T/log2"; fail "package-release.sh with linux binaries failed"; }
[ "$(cat "$T/out-lx/panel-linux-arm64")" = linux-arm ] || fail "panel-linux-arm64 content"
[ "$(cat "$T/out-lx/panel-linux-x64")" = linux-x64 ] || fail "panel-linux-x64 content"
[ -x "$T/out-lx/panel-linux-x64" ] || fail "panel-linux-x64 not executable"
[ "$(awk '{ print $2 }' "$T/out-lx/SHA256SUMS" | sort | tr '\n' ' ')" = "install.sh panel panel-linux-arm64 panel-linux-x64 panel-termux-android-arm64.tar.gz " ] ||
  fail "SHA256SUMS entries with linux binaries"
(cd "$T/out-lx" && sha256sum -c SHA256SUMS >/dev/null) || fail "SHA256SUMS with linux binaries does not verify"

# 5. Bad input is rejected.
if sh "$HERE/package-release.sh" "$T/panel-android-arm64" "$T/o2" >/dev/null 2>&1; then fail "missing tag accepted"; fi
if sh "$HERE/package-release.sh" "$T/panel-android-arm64" "$T/o2" 0.3.0 >/dev/null 2>&1; then fail "tag without v accepted"; fi
if sh "$HERE/package-release.sh" "$T/panel-android-arm64" "$T/o2" 'v1/&x' >/dev/null 2>&1; then fail "unsafe tag accepted"; fi
if sh "$HERE/package-release.sh" "$T/nope" "$T/o2" "$TAG" >/dev/null 2>&1; then fail "missing binary accepted"; fi

echo "package-release.test.sh: all checks passed"
