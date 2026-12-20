#!/bin/bash
# Build what the install needs (tools/fetch_platform.sh first): the base's bootloader and installer, and our restore
# installer (fw/restore/), with the base's script (it wants Docker: docker_shim.sh). The result, with the base's Python modules tools/pocket.py uses, goes to build/base/.
#   tools/build_base.sh [sketch dir]     also build that sketch of the base's, as a baseline
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
P="${PLATFORM_DIR:-$HOME/.cache/pocket-pad-fm1/platform}"
BIN="$(dirname "$P")/bin"
export PATH="$BIN:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"     # without Windows' folders

mkdir -p "$BIN"
install -m755 "$HERE/tools/docker_shim.sh" "$BIN/docker"
for t in make git python3 cc rsync; do
    command -v "$t" >/dev/null || { echo "missing: $t (Ubuntu: sudo apt install build-essential rsync)" >&2; exit 1; }
done

cd "$P"
[ $# = 0 ] || host/build_sketch.sh "$1"
# Pocket Pad FM-1's restore installer (fw/restore/) is built with the base's installer, from its flash code
cp "$HERE"/fw/restore/restore.{c,ld} "$HERE/sketches/PocketHost/restore_format.h" fw/boot/
fw/boot/build.sh
mkdir -p "$HERE/build/base"
cp fw/boot/out/{boot,install,restore}.bin host/{bootpkg,jlimage,install_from_stock,sinco_flash,sinco_dump}.py "$HERE/build/base/"
cp sdk/fw-AC63_BT_SDK/cpu/br25/tools/cfg_tool.bin "$HERE/build/base/" 2>/dev/null || true
sha256sum "$HERE"/build/base/*.bin
