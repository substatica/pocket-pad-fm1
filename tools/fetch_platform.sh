#!/bin/bash
# Fetch the firmware this project builds on, at pinned commits, with JieLi's compiler, and apply patches/base/*.patch.
#   DRCRecoveryData/open-smc-pad-pocket (MIT), its submodules the build needs, JieLi's Linux toolchain (from JieLi,
#   checked by SHA-256 as the base's own CI does).
# Linux x86-64 or WSL. Goes to $PLATFORM_DIR (default: ~/.cache/pocket-pad-fm1/platform, off the slow /mnt/c).
# Run again any time: what is there is kept, and the patched files are reset first.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
P="${PLATFORM_DIR:-$HOME/.cache/pocket-pad-fm1/platform}"
BASE_REPO=https://github.com/DRCRecoveryData/open-smc-pad-pocket
BASE_SHA=f84ab27447431dfa19af9b9e7159e613cd7f7736
SUBMODULES="sdk/fw-AC63_BT_SDK third_party/tinyusb third_party/ArduinoCore-API"
JL=https://jl-update.oss-cn-shenzhen.aliyuncs.com
TC=jieli-linux-toolchains-20260730.1.tar.xz
TC_SHA=a1545cddbc451a06bac43eb5cd96d831470c42a97c5c0b1f98879a20fc7647bd
PB=jieli-linux-post-build-tools-20260923.1.tar.xz
PB_SHA=6949d48c4cd82e274d7943d4ca67f214593fdb4f699ef9f51c2ecc78125ab739

mkdir -p "$P"
cd "$P"
if [ ! -d .git ]; then
    git init -q
    git remote add origin "$BASE_REPO"
fi
git cat-file -e "$BASE_SHA^{commit}" 2>/dev/null || git fetch -q --depth 1 origin "$BASE_SHA"
git checkout -q --force "$BASE_SHA"
for m in $SUBMODULES; do
    echo "submodule $m"
    git submodule update --init --depth 1 "$m"
done

get() {     # FILE SHA DEST
    [ -e "$3/.sha256" ] && [ "$(cat "$3/.sha256")" = "$2" ] && return
    echo "downloading $1"
    mkdir -p "$3"
    # (JieLi's server is far from most CI runners and resets now and then: retry every error, resume what came)
    curl -fL --retry 10 --retry-all-errors --retry-delay 5 -C - -sS -o "$3/$1" "$JL/$1"
    echo "$2  $3/$1" | sha256sum -c
    tar -xJf "$3/$1" -C "$3"
    rm "$3/$1"
    echo "$2" > "$3/.sha256"
}
get "$TC" "$TC_SHA" tools/jl-toolchain
get "$PB" "$PB_SHA" tools/jl-postbuild

# The SDK's Makefile expects TinyUSB inside the SDK (the base's Docker build mounts it there)
mkdir -p sdk/fw-AC63_BT_SDK/third_party
ln -sfn ../../../third_party/tinyusb sdk/fw-AC63_BT_SDK/third_party/tinyusb

for p in "$HERE"/patches/base/*.patch; do
    [ -e "$p" ] || continue
    echo "patch: $(basename "$p")"
    git apply "$p"
done
echo "platform ready: $P"
