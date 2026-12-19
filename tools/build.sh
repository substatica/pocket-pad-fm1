#!/bin/bash
# Build a sketch of this repository with the USB host driver (fw/usb) in the base's core.
#   tools/fetch_platform.sh        once, and again when patches/ change
#   tools/build.sh [sketch dir]    default sketches/PocketHost; the result goes to build/<name>.bin
# Linux x86-64 or WSL.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
P="${PLATFORM_DIR:-$HOME/.cache/smc-pad-pocket-fm/platform}"
SKETCH="$(cd "${1:-$HERE/sketches/PocketHost}" && pwd)"
NAME="$(basename "$SKETCH")"
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"      # without Windows' folders

grep -q usb_host_br25 "$P/fw/smcpad/board/br25/Makefile" || { echo "run tools/fetch_platform.sh first" >&2; exit 1; }

put() {     # a changed file only: a newer one rebuilds the whole core
    mkdir -p "$(dirname "$2")"
    cmp -s "$1" "$2" || cp "$1" "$2"
}
for f in "$HERE"/fw/usb/*; do
    put "$f" "$P/fw/smcpad/usb/$(basename "$f")"
done
put "$HERE/fw/usb/usb_host_br25.h" "$P/arduino/smcpad/libraries/SMCPadUSBHost/src/usb_host_br25.h"

rm -rf "$P/work/src/$NAME"
mkdir -p "$P/work/src" "$HERE/build"
cp -r "$SKETCH" "$P/work/src/$NAME"
"$P/host/build_sketch.sh" "$P/work/src/$NAME"
cp "$P/work/sketch/$NAME/$NAME.bin" "$HERE/build/$NAME.bin"
sha256sum "$HERE/build/$NAME.bin"
