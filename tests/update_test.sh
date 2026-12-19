#!/bin/bash
# The MIDI updater (sketches/PocketHost/update.h) against a simulated flash, with memory checks; the expected image is
# made by the base's jlimage.py (build/base/, tools/build_base.sh), the same code that packages the bootloader's.
#   tests/update_test.sh [firmware.bin]      default build/PocketHost.bin. Linux or WSL.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
FW="${1:-$HERE/build/PocketHost.bin}"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
python3 - "$HERE/build/base" "$FW" "$T/want.bin" <<'EOF'
import sys
sys.path.insert(0, sys.argv[1])
import jlimage as J
open(sys.argv[3], "wb").write(J.sfc_encrypt_at(open(sys.argv[2], "rb").read(), 0x9000, key=0x980F))
EOF
CXX="$(command -v clang++ || command -v g++)"
"$CXX" -std=c++14 -O1 -g -Wall -Wextra -fsanitize=address,undefined -fno-sanitize-recover=all \
    -o "$T/update_test" "$HERE/tests/update_test.cpp"
"$T/update_test" "$FW" "$T/want.bin"
