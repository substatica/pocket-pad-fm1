#!/bin/bash
# Stands in for `docker` when the base firmware's build scripts run where there is no Docker (WSL, Linux x86-64).
# Those scripts only use it to see a few folders at fixed paths, so this gives them a private root with the same
# bind mounts, in a user namespace: no root, no daemon, nothing left behind.
#
# Handles what fw/build.sh and fw/boot/build.sh use: `docker image inspect`, `docker build` (both no-ops) and
# `docker run --rm [-i] [--platform P] [-e K=V]... [-v SRC:DST[:ro]]... IMAGE CMD...`
# tools/build_base.sh puts it on PATH as "docker".
set -euo pipefail

case "${1:-}" in
    image|build) exit 0 ;;
    run) shift ;;
    *) echo "docker_shim: unsupported: $*" >&2; exit 2 ;;
esac

vols=() envs=()
while [ $# -gt 0 ]; do
    case "$1" in
        --rm|-i) shift ;;
        --platform) shift 2 ;;
        -e) envs+=("$2"); shift 2 ;;
        -v) vols+=("$2"); shift 2 ;;
        -*) echo "docker_shim: unsupported option $1" >&2; exit 2 ;;
        *) shift; break ;;                  # the image name
    esac
done
[ $# -gt 0 ] || { echo "docker_shim: no command" >&2; exit 2; }

root=$(mktemp -d)
trap 'rmdir "$root" 2>/dev/null || true' EXIT
export SHIM_ROOT=$root SHIM_VOLS="$(printf '%s\n' "${vols[@]}")"

env "${envs[@]}" unshare --user --map-root-user --mount bash -c '
    set -euo pipefail
    R=$SHIM_ROOT
    mount -t tmpfs tmpfs "$R"
    for d in usr etc; do mkdir "$R/$d"; mount --rbind "/$d" "$R/$d"; done
    for d in bin sbin lib lib64; do                     # links into /usr, or folders of their own
        if [ -L "/$d" ]; then ln -s "$(readlink "/$d")" "$R/$d"
        elif [ -d "/$d" ]; then mkdir "$R/$d"; mount --rbind "/$d" "$R/$d"; fi
    done
    mkdir "$R/dev" "$R/proc" "$R/tmp" "$R/work" "$R/opt"
    mount --rbind /dev "$R/dev"
    mount --rbind /proc "$R/proc"
    while IFS= read -r v; do
        [ -n "$v" ] || continue
        ro=; case "$v" in *:ro) ro=1; v=${v%:ro} ;; esac
        src=${v%:*} dst=$R${v##*:}
        mkdir -p "$dst"
        mount --bind "$src" "$dst"
        [ -z "$ro" ] || mount -o remount,bind,ro "$dst"
    done <<< "$SHIM_VOLS"
    exec chroot "$R" /usr/bin/env -u SHIM_ROOT -u SHIM_VOLS HOME=/tmp TMPDIR=/tmp \
        /bin/bash -c '\''cd /work && exec "$@"'\'' sh "$@"
' sh "$@"
