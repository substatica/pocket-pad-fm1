#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Update Pocket Pad FM-1 over MIDI, as the web page does (web/js/update.js; the pad's side: sketches/PocketHost/update.h);
or put the factory firmware back from a backup of the same model (web/js/restore.js; sketches/PocketHost/restore.h).

    python tools/midi_update.py info
    python tools/midi_update.py install build/PocketHost.bin
    python tools/midi_update.py restore <backup.zip from the flash page, or the _view.bin tools/backup_stock.py saved>

The pad keeps running its firmware until the whole new one is in its flash and checked; only then does it copy it
over itself and restart (a few seconds). If that copy is cut short, the bootloader finds a bad checksum and waits in
DFU mode: tools/pocket.py flash, or the web page, puts a firmware back.

restore (Pocket Pad FM-1 1.2.0 or later) sends the factory firmware and the restore installer (build/base/restore.bin,
tools/build_base.sh), and the pad hands over to the installer; the factory firmware is back in about 15 s, and is then
read back through its own read command and compared with the backup. restore_format.h has where a power cut matters.

Needs:  pip install mido python-rtmidi
"""
import argparse
import hashlib
import io
import json
import pathlib
import re
import sys
import time
import zipfile
import zlib

HEAD = [0x7D, 0x50, 0x50]
CHUNK = 512
RESULTS = {0: "refused", 2: "too big", 3: "could not erase", 4: "could not write", 5: "did not read back as sent",
           6: "out of order", 7: "checksum wrong", 8: "not a firmware the Pocket can start", 9: "no update going",
           10: "this firmware leaves no room for the staging", 11: "not laid out as the factory firmware",
           12: "not the installer this firmware knows", 13: "could not keep a copy of the bootloader: nothing changed",
           14: "the handover did not read back and was undone: nothing changed",
           15: "the handover did not read back, nor did undoing it: KEEP THE POCKET POWERED and run restore again",
           16: "this backup is of the other model: its firmware keeps the pad's data elsewhere than this Pocket has it"}
ROOT = pathlib.Path(__file__).resolve().parent.parent
DEST, IMAGE_LEN, VM, ERASE_END = 0x1000, 0x25000, 0x26000, 0x75000
SETTINGS = 0x25000     # the factory firmware's VM (its settings) starts here; it rewrites them as it starts


def pack7(b):
    out = []
    for i in range(0, len(b), 7):
        part = b[i:i + 7]
        out.append(sum(((x >> 7) & 1) << j for j, x in enumerate(part)))
        out += [x & 0x7F for x in part]
    return out


def put7(v, n):
    return [(v >> (7 * i)) & 0x7F for i in range(n)]


def get7(b):
    return sum(x << (7 * i) for i, x in enumerate(b))


class Pad:
    def __init__(self):
        import mido
        self.mido = mido
        ins = [n for n in mido.get_input_names() if re.search(r"smc-pad pocket (midi|open fw)", n, re.I)]
        ins.sort(key=lambda n: bool(re.match(r"MIDI(IN|OUT)\d", n)))
        if not ins:
            sys.exit(f"no Pocket Pad FM-1 among {mido.get_input_names()} (is a browser tab holding it?)")
        key = lambda n: re.sub(r"MIDI(IN|OUT)", "", n).rsplit(" ", 1)[0]
        outs = [n for n in mido.get_output_names() if key(n) == key(ins[0])]
        self.inp, self.out = mido.open_input(ins[0]), mido.open_output(outs[0])

    def ask(self, code, body=(), timeout=2.0):
        while self.inp.poll():
            pass
        self.out.send(self.mido.Message("sysex", data=HEAD + [code] + list(body)))
        end = time.time() + timeout
        while time.time() < end:
            m = self.inp.poll()
            if m is None:
                time.sleep(0.001)
            elif m.type == "sysex" and list(m.data[:4]) == HEAD + [code + 0x40]:
                return list(m.data[4:])
        return None

    def info(self):
        r = self.ask(0x10, timeout=1.0)
        if r is None:
            return None
        return {"protocol": r[0], "last": ["none", "done", "had problems"][r[1]] if r[1] < 3 else r[1],
                "largest": get7(r[2:5]), "version": bytes(r[5:]).decode()}


def load_backup(path):
    """(view, raw) of a factory backup: the flash page's ZIP, or tools/backup_stock.py's <name>_view.bin next to
    <name>_raw.bin. Checked as web/js/restore.js openBackup checks it."""
    import backup_stock as B
    if path.suffix.lower() == ".zip":
        z = zipfile.ZipFile(io.BytesIO(path.read_bytes()))
        names = {pathlib.PurePath(n).name: n for n in z.namelist()}
        if "view.bin" not in names or "raw.bin" not in names:
            sys.exit("not a backup of the factory firmware: no view.bin and raw.bin in it (made after the first install?)")
        view, raw = z.read(names["view.bin"]), z.read(names["raw.bin"])
        info = json.loads(z.read(names["info.json"])) if "info.json" in names else {}
        for n, d in (("view.bin", view), ("raw.bin", raw)):
            if info.get("sha256", {}).get(n) not in (None, hashlib.sha256(d).hexdigest()):
                sys.exit(f"{n} does not match the checksum it was saved with: the file is damaged")
    else:
        view = path.read_bytes()
        raw = pathlib.Path(str(path).replace("_view.bin", "_raw.bin")).read_bytes()
    report, vm = B.check(view)
    if not report.get("ok"):
        sys.exit("the backup's factory firmware does not pass its own checks")
    if vm != VM or any(b != 0xFF for b in view[VM:ERASE_END]):
        sys.exit("the backup is not laid out as the pads this restore knows")
    if B.view_to_raw(view, vm)[:VM] != raw[:VM]:
        sys.exit("the backup's raw and view are not the same flash")
    return view, raw


def installer_area(view):
    """build/base/restore.bin as an app area for 0x1000, with the backup's directory and cfg_tool.bin (web/js/restore.js)."""
    sys.path.insert(0, str(ROOT / "build" / "base"))
    import jlimage as J
    code = (ROOT / "build" / "base" / "restore.bin").read_bytes()
    if b"PPFR installer 1" not in code:
        sys.exit("build/base/restore.bin is not the restore installer (tools/build_base.sh)")
    d = J.read_dir(view, DEST)
    cfg = view[DEST + d[2].offset:DEST + d[2].offset + d[2].size]
    area = bytes(J.build_app_area(code, cfg, d, entry_vma=0x1E00120, vm=(0x71000, 0x4000), prct_size=0x71000))
    if len(area) > 0x2000:
        sys.exit("the restore installer is too big for its place")
    return area


def send_part(pad, part, data):
    r = pad.ask(0x15, [part] + put7(len(data), 3) + put7(zlib.crc32(data), 5), timeout=20)
    if not r or r[:2] != [part, 1]:
        sys.exit(f"part {part}: {RESULTS.get(r[1], r) if r else 'no answer'}")
    for off in range(0, len(data), CHUNK):
        body = [part] + put7(off, 3) + pack7(data[off:off + CHUNK])
        for _ in range(3):
            r = pad.ask(0x16, body, timeout=3)
            if r is not None:
                break
        if r is None or r[0] != part or get7(r[1:4]) != off or r[4] != 1:
            sys.exit(f"part {part} at {off}: {RESULTS.get(r[4], r) if r else 'no answer'}")
        print(f"\r  part {part}: {min(off + CHUNK, len(data))}/{len(data)}", end="", flush=True)
    print()


def restore(pad, path):
    import backup_stock as B
    view, raw = load_backup(path)
    inst = installer_area(view)
    r = pad.ask(0x14, timeout=2)
    if r is None:
        sys.exit("this firmware cannot put the factory firmware back: install Pocket Pad FM-1 1.2.0 or later first")
    crcs = [get7(r[4 + 5 * i:9 + 5 * i]) for i in range(11)]
    differ = [ERASE_END + 0x1000 * i for i, c in enumerate(crcs) if c != zlib.crc32(raw[ERASE_END + 0x1000 * i:ERASE_END + 0x1000 * (i + 1)])]
    print(f"room: {'yes' if r[0] == 1 else 'NO'}, chip key {get7(r[1:4]):#06x}; the pad's own data (never written) "
          f"differs from the backup's at: {', '.join(hex(a) for a in differ) or 'nowhere'}"
          + (" (another pad's backup: fine, if it is of the same model)" if differ else ""))
    if r[0] != 1:
        sys.exit(RESULTS[10])
    t0 = time.time()
    send_part(pad, 1, view[DEST:DEST + IMAGE_LEN])
    send_part(pad, 2, inst)
    r = pad.ask(0x17, timeout=30)
    if r != [1]:
        sys.exit(f"go: {RESULTS.get(r[0], r) if r else 'no answer'}")
    print(f"handed over ({time.time() - t0:.0f} s): the installer is putting the factory firmware back; leave the Pocket powered")
    pad.inp.close()
    pad.out.close()
    import mido
    for _ in range(90):
        time.sleep(1)
        try:
            link, name = B.find_pad(mido)
        except SystemExit:
            continue
        print(f"back: {name}; reading it back")
        try:
            bad = [a for a in range(0, SETTINGS, 0x1000)        # the factory firmware reads B.CHUNK bytes at a time
                   if b"".join(link.read(a + o, B.CHUNK) for o in range(0, 0x1000, B.CHUNK)) != view[a:a + 0x1000]]
        finally:
            link.close()
        if bad:
            sys.exit(f"{len(bad)} sectors differ from the backup: {', '.join(hex(a) for a in bad[:8])}")
        print(f"the factory firmware, and 0..{SETTINGS:#x} (sector 0, the firmware) is the backup byte for byte")
        return
    sys.exit("the factory firmware has not answered in 90 s; leave the Pocket powered a while, then switch it off and on")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("info")
    p = sub.add_parser("install")
    p.add_argument("firmware", type=pathlib.Path)
    p = sub.add_parser("restore")
    p.add_argument("backup", type=pathlib.Path)
    a = ap.parse_args()
    if a.cmd == "restore":
        load_backup(a.backup)                           # (before anything talks to the pad)
    pad = Pad()
    about = pad.info()
    if about is None:
        sys.exit("the Pocket does not answer: its firmware has no MIDI updater (use tools/pocket.py flash)")
    print(f"Pocket Pad FM-1 {about['version']}, updater {about['protocol']}, last update: {about['last']}, "
          f"room: {about['largest']} bytes")
    if a.cmd == "info":
        return
    if a.cmd == "restore":
        return restore(pad, a.backup)
    fw = a.firmware.read_bytes()
    if len(fw) > about["largest"]:
        sys.exit(f"{len(fw)} bytes is too big")
    t0 = time.time()
    r = pad.ask(0x11, put7(len(fw), 3) + put7(zlib.crc32(fw), 5), timeout=20)
    if r != [1]:
        sys.exit(f"begin: {RESULTS.get(r[0], r) if r else 'no answer'}")
    for off in range(0, len(fw), CHUNK):
        body = put7(off, 3) + pack7(fw[off:off + CHUNK])
        for _ in range(3):
            r = pad.ask(0x12, body, timeout=3)
            if r is not None:
                break
        if r is None or get7(r[:3]) != off or r[3] != 1:
            sys.exit(f"piece at {off}: {RESULTS.get(r[3], r) if r else 'no answer'}")
        print(f"\r{min(off + CHUNK, len(fw))}/{len(fw)}", end="", flush=True)
    print(f"  ({time.time() - t0:.1f} s)")
    r = pad.ask(0x13, timeout=20)
    if r != [1]:
        sys.exit(f"finish: {RESULTS.get(r[0], r) if r else 'no answer'}")
    print("checked: the Pocket copies it and restarts")
    pad.inp.close()
    pad.out.close()
    for _ in range(30):
        time.sleep(1)
        try:
            pad = Pad()
        except (SystemExit, OSError, RuntimeError):     # not back yet, or Windows still setting its port up
            continue
        about = pad.info()
        pad.inp.close()
        pad.out.close()
        if about:
            print(f"back: Pocket Pad FM-1 {about['version']}, last update: {about['last']}")
            return
    sys.exit("the Pocket did not come back in 30 s: if its pads are dark it waits in DFU mode; use tools/pocket.py flash")


if __name__ == "__main__":
    main()
