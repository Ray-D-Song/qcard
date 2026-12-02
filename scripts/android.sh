#!/usr/bin/env bash
set -euo pipefail

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
case "${1:-}" in
  build|install) mode="$1" ;;
  *) die 'Usage: bash scripts/android.sh build | install [device-serial]' ;;
esac
[[ $# -le 2 && ( "$mode" == install || $# -eq 1 ) ]] || die 'Unexpected arguments'

repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
runner=()
if command -v mise >/dev/null 2>&1; then runner=(mise exec --); fi
run() { "${runner[@]}" "$@"; }

export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ -z "$ANDROID_HOME" ]] && command -v mise >/dev/null 2>&1; then
  ANDROID_HOME="$(mise where android-sdk)"
fi
[[ -d "$ANDROID_HOME/platforms" ]] || die 'Set ANDROID_HOME to a Linux Android SDK, or install android-sdk with mise'
export ANDROID_SDK_ROOT="$ANDROID_HOME"

abi=arm64-v8a
if [[ "$mode" == install ]]; then
  serial="${2:-${ANDROID_SERIAL:-}}"
  if [[ -z "$serial" ]]; then
    device_list="$(run adb devices)"
    mapfile -t devices < <(awk 'NR > 1 && NF { print $1 }' <<< "$device_list")
    [[ ${#devices[@]} -gt 0 ]] || die 'No Android device found; connect USB and attach it to WSL first'
    [[ ${#devices[@]} -eq 1 ]] || die 'Multiple devices found; pass the target serial to android:install'
    serial="${devices[0]}"
  fi
  [[ "$(run adb -s "$serial" get-state 2>/dev/null || true)" == device ]] || die "Device $serial is not ready; unlock it and authorize USB debugging"
  abi="$(run adb -s "$serial" shell getprop ro.product.cpu.abi | tr -d '\r')"
  case "$abi" in
    arm64-v8a|armeabi-v7a|x86|x86_64) ;;
    *) die "Unsupported device ABI: $abi" ;;
  esac
  printf 'Target: %s (%s)\n' "$serial" "$abi"
fi

printf '\n[1/4] Build shared package\n'
run pnpm --filter @qcard/shared build
printf '\n[2/4] Build standalone Release APK (%s)\n' "$abi"
gradle_args=(:app:assembleRelease "-PreactNativeArchitectures=$abi" --console=plain --max-workers=4)
if [[ "${ANDROID_USE_MIRROR:-0}" == 1 ]]; then
  gradle_args+=(--init-script "$repo_root/scripts/android-repositories.init.gradle")
fi
(cd app/android && run ./gradlew "${gradle_args[@]}")

apk="$repo_root/app/android/app/build/outputs/apk/release/app-release.apk"
build_tools="$(find "$ANDROID_HOME/build-tools" -mindepth 2 -maxdepth 2 -name apksigner -print | sort -V | tail -n 1)"
[[ -n "$build_tools" ]] || die 'Android SDK Build-Tools apksigner was not found'
build_tools="$(dirname "$build_tools")"
printf '\n[3/4] Verify APK signature\n'
run "$build_tools/apksigner" verify "$apk"
printf 'APK: %s\n' "$apk"
if [[ "$mode" == build ]]; then exit 0; fi

badging="$("$build_tools/aapt" dump badging "$apk")"
package="$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<< "$badging")"
activity="$(sed -n "s/^launchable-activity: name='\([^']*\)'.*/\1/p" <<< "$badging")"
[[ -n "$package" && -n "$activity" ]] || die 'Could not read the package and launcher activity from the APK'
printf '\n[4/4] Install and launch %s\n' "$package"
# Push installation avoids slow streamed transfers over the WSL USB/IP bridge.
run adb -s "$serial" install --no-streaming -r "$apk"
run adb -s "$serial" shell am start -W -n "$package/$activity"
sleep 3
if ! run adb -s "$serial" shell pidof "$package"; then
  run adb -s "$serial" logcat -d -t 100 -s ReactNativeJS AndroidRuntime >&2
  die 'App exited after launch; see the crash log above'
fi
printf 'Installed and running: %s on %s\n' "$package" "$serial"
