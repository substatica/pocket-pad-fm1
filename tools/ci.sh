#!/bin/bash
# Everything, from nothing: fetch the platform, build the bootloader, installer, firmware and simulator, run every test,
# and fill web/firmware/. What .github/workflows/release.yml runs; Linux x86-64 or WSL (the Node tests need node 22+,
# the page tests Chrome; without them those are skipped here).
set -euo pipefail
cd "$(dirname "$0")/.."
tools/fetch_platform.sh
tools/build_base.sh
tools/build.sh
tools/test.sh
bash tests/build_sim.sh
bash tests/update_test.sh
bash tests/restore_test.sh
python3 tools/flash_page.py --prepare
if command -v node >/dev/null; then
    node --test tests/web_test.mjs tests/update_web_test.mjs tests/presets_test.mjs tests/update_midi_test.mjs \
        tests/restore_web_test.mjs tests/restore_midi_test.mjs
    node tests/web_page_test.mjs
else
    echo "no node: the web tests were not run" >&2
fi
