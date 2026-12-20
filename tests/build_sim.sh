#!/bin/bash
# The real sketch as a Linux program, in the base's simulator (arduino/sim): build/sim-PocketHost, for presets_test.mjs;
# and build/restore-run, the restore installer on a flash file.
# Needs tools/fetch_platform.sh, and clang or g++. Linux x86-64 or WSL.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
P="${PLATFORM_DIR:-$HOME/.cache/pocket-pad-fm1/platform}"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir "$T/sketch" "$T/bin"
for c in clang:gcc clang++:g++; do          # with memory checks, also when linking
    real="$(command -v ${c%:*} || command -v ${c#*:})"
    printf '#!/bin/sh\nexec %s -fsanitize=address,undefined -fno-sanitize-recover=all "$@"\n' "$real" > "$T/bin/${c%:*}"
    chmod +x "$T/bin/${c%:*}"
done
cp "$HERE/tests/sim_host.ino" "$T/sketch/0.ino"
cp "$HERE/sketches/PocketHost/PocketHost.ino" "$T/sketch/1.ino"
cp "$HERE/fw/usb/usb_host_br25.h" "$HERE/sketches/PocketHost/savers.h" "$HERE/sketches/PocketHost/intros.h" "$HERE/sketches/PocketHost/update.h" \
    "$HERE/sketches/PocketHost/restore.h" "$HERE/sketches/PocketHost/restore_format.h" "$T/sketch/"
mkdir -p "$HERE/build"
PATH="$T/bin:$PATH" sh "$P/arduino/sim/build.sh" "$T/sketch" "$T/sim"
cp "$T/sim" "$HERE/build/sim-PocketHost"
# the restore installer on a flash file, for restore_midi_test.mjs (fw/restore/restore.c with the base's jlfs.c)
"$T/bin/clang" -std=gnu11 -O1 -g -Wall -DRESTORE_TEST -I"$P/fw/boot" -I"$HERE/sketches/PocketHost" -o "$HERE/build/restore-run" \
    "$HERE/tests/restore_run.c" "$HERE/fw/restore/restore.c" "$P/fw/boot/jlfs.c"
