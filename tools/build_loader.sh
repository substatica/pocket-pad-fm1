#!/bin/bash
# Build the flash loader for the BR25 ROM's download mode (loader/: M-Flasher uploads it), for slots A (0x20000) and
# B (0x24000), with the platform's JieLi toolchain (tools/fetch_platform.sh) and the base's raw SPI flash driver
# (fw/boot/flash.c, libc.c: open-smc-pad-pocket, MIT). Output: build/loader/pocket-loader-{a,b}.{bin,elf,dis}.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
P="${PLATFORM_DIR:-$HOME/.cache/pocket-pad-fm1/platform}"
T="$(ls -d "$P"/tools/jl-toolchain/jieli-linux-toolchains-*/ | head -1)pi32v2/bin"
OUT="$HERE/build/loader"
mkdir -p "$OUT"

cc() {
    "$T/clang" -target pi32v2 -mcpu=r3 -integrated-as -Oz -fno-common -ffreestanding -fno-builtin \
        -ffunction-sections -fdata-sections -Wall -Wno-unused-function -mllvm -enable-ipra=false \
        -I"$P/fw/boot" -c "$1" -o "$2"
}
cc "$HERE/loader/loader.c" "$OUT/loader.o"
cc "$P/fw/boot/flash.c" "$OUT/flash.o"
cc "$P/fw/boot/libc.c" "$OUT/libc.o"

for slot in a:0x20000 b:0x24000; do
    name=${slot%%:*} addr=${slot#*:}
    sed "s/LOAD_ADDR/$addr/" "$HERE/loader/loader.ld" > "$OUT/loader-$name.ld"
    "$T/ld" -T "$OUT/loader-$name.ld" --gc-sections "$OUT/loader.o" "$OUT/flash.o" "$OUT/libc.o" \
        -o "$OUT/pocket-loader-$name.elf" -Map "$OUT/pocket-loader-$name.map"
    "$T/objcopy" -O binary -j .image "$OUT/pocket-loader-$name.elf" "$OUT/pocket-loader-$name.bin"
    "$T/objdump" -d "$OUT/pocket-loader-$name.elf" > "$OUT/pocket-loader-$name.dis"
    end=$("$T/objdump" -t "$OUT/pocket-loader-$name.elf" | awk '$NF=="bss_end"{print $1}')
    printf '%s: %d bytes at %s, .bss to 0x%s\n' "pocket-loader-$name" "$(stat -c %s "$OUT/pocket-loader-$name.bin")" "$addr" "$end"
done
