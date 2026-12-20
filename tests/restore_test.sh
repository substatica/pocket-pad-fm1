#!/bin/bash
# Putting the factory firmware back (sketches/PocketHost/restore.h, fw/restore/restore.c) on a simulated flash, with a
# power cut at every erase and write, and memory checks. The inputs are made by the base's jlimage.py (build/base/,
# tools/build_base.sh), the code that packages the bootloader: a made-up factory image laid out as the real one, or the
# real one with a backup:
#   tests/restore_test.sh [backup_raw.bin]     a backup's raw.bin (never in this repository): the whole flash is set up
#                                              from it and must come back as it, byte for byte. Linux or WSL.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
P="${PLATFORM_DIR:-$HOME/.cache/pocket-pad-fm1/platform}"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
python3 - "$HERE/build/base" "$HERE/build/PocketHost.bin" "$T" "${1:-}" <<'EOF'
import random
import sys
sys.path.insert(0, sys.argv[1])
import jlimage as J
base, app, out, backup = sys.argv[1:5]
cfg = open(f"{base}/cfg_tool.bin", "rb").read()                        # (the SDK's, as built)
KEY, DEST, LEN = 0x980F, 0x1000, 0x25000
OPEN_VM = (0x71000, 0x4000)
# where the two models keep the pad's data (the directory's offsets are flash addresses), and their factory VM
LAYOUTS = {
    "M-VAVE": ({"BTIF": (0x79000, 0x1000), "EXIF": (0x7A000, 0x1000), "USRFLASH": (0x7B000, 0x3000), "USRTRIM": (0x7E000, 0x1000)}, (0x25000, 0x54000)),
    "Donner": ({"BTIF": (0x77000, 0x1000), "EXIF": (0x78000, 0x1000), "USRFLASH": (0x79000, 0x5000), "USRTRIM": (0x7E000, 0x1000)}, (0x25000, 0x52000)),
}

def laid_out(model):
    t = J.default_template()
    for e in t[5:]:
        e.offset, e.size = LAYOUTS[model][0][e.label]
    return t

def area(code, template, **kw):
    return bytes(J.build_app_area(code, cfg, template, entry_vma=0x1E00120, **kw))

def factory_of(template, vm):
    rnd = random.Random(1)
    code = bytes(rnd.randrange(256) for _ in range(142188))               # the factory app.bin's size
    return area(code, template, vm=vm, prct_size=0x25000).ljust(LEN, b"\xff")

if backup:
    raw = open(backup, "rb").read()
    factory = J.sfc_encrypt_at(raw[DEST:DEST + LEN], DEST, key=KEY)        # stored -> plain: the same XOR
    open(f"{out}/backup_raw.bin", "wb").write(raw)
    template = J.read_dir(factory)                                       # the install copies the factory's
    other = "Donner" if template[5].offset == 0x79000 else "M-VAVE"
else:
    template, other = laid_out("M-VAVE"), "Donner"
    factory = factory_of(template, LAYOUTS["M-VAVE"][1])
badvm = bytearray(area(bytes(range(256)) * 64, template, vm=(0x30000, 0x4000), prct_size=0x25000))
badvm += b"\xff" * (LEN - len(badvm))
files = {
    "factory.bin": factory,
    "factory_stored.bin": J.sfc_encrypt_at(factory, DEST, key=KEY),
    "boot.bin": area(open(f"{base}/boot.bin", "rb").read(), template, vm=OPEN_VM, prct_size=OPEN_VM[0]),
    "installer.bin": area(open(f"{base}/restore.bin", "rb").read(), template, vm=OPEN_VM, prct_size=OPEN_VM[0]),
    "untagged.bin": area(open(f"{base}/install.bin", "rb").read(), template, vm=OPEN_VM, prct_size=OPEN_VM[0]),
    "othermodel.bin": factory_of(laid_out(other), LAYOUTS[other][1]),     # the other model's factory firmware
    "vmover.bin": factory_of(template, (0x25000, 0x56000)),               # its VM reaching into the pad's data
    "app.bin": open(app, "rb").read(),
    "badvm.bin": bytes(badvm),
}
for n, d in files.items():
    open(f"{out}/{n}", "wb").write(d)
print(f"installer area: {len(files['installer.bin'])} bytes")
EOF
CC="$(command -v clang || command -v gcc)"
CXX="$(command -v clang++ || command -v g++)"
SAN="-fsanitize=address,undefined -fno-sanitize-recover=all"
"$CC" -std=gnu11 -O1 -g -Wall -Wextra -Wno-unused-parameter $SAN -I"$P/fw/boot" -c "$P/fw/boot/jlfs.c" -o "$T/jlfs.o"
"$CC" -std=gnu11 -O1 -g -Wall -Wextra $SAN -DRESTORE_TEST -I"$P/fw/boot" -I"$HERE/sketches/PocketHost" \
    -c "$HERE/fw/restore/restore.c" -o "$T/restore.o"
"$CXX" -std=c++14 -O1 -g -Wall -Wextra $SAN -o "$T/restore_test" "$HERE/tests/restore_test.cpp" "$T/restore.o" "$T/jlfs.o"
"$T/restore_test" "$T"
