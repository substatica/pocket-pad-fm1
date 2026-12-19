#!/bin/bash
# The host driver against a model of the controller (tests/): no hardware, no toolchain but cc.
set -euo pipefail
cd "$(dirname "$0")/.."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
cc -std=gnu11 -g -Wall -Wextra -fsanitize=address,undefined -DUH_TEST -Ifw/usb -Itests tests/usb_host_test.c -o "$T/t"
"$T/t"
