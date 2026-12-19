#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Update SMC-PAD Pocket FM over MIDI, as the web page does (web/js/update.js; the pad's side: sketches/PocketHost/update.h).

    python tools/midi_update.py info
    python tools/midi_update.py install build/PocketHost.bin

The pad keeps running its firmware until the whole new one is in its flash and checked; only then does it copy it
over itself and restart (a few seconds). If that copy is cut short, the bootloader finds a bad checksum and waits in
DFU mode: tools/pocket.py flash, or the web page, puts a firmware back.

Needs:  pip install mido python-rtmidi
"""
import argparse
import pathlib
import re
import sys
import time
import zlib

HEAD = [0x7D, 0x50, 0x50]
CHUNK = 512
RESULTS = {0: "refused", 2: "too big", 3: "could not erase", 4: "could not write", 5: "did not read back as sent",
           6: "out of order", 7: "checksum wrong", 8: "not a firmware the Pocket can start", 9: "no update going"}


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
        ins = [n for n in mido.get_input_names() if re.search(r"smc-pad pocket midi", n, re.I)]
        ins.sort(key=lambda n: bool(re.match(r"MIDI(IN|OUT)\d", n)))
        if not ins:
            sys.exit(f"no SMC-PAD Pocket FM among {mido.get_input_names()} (is a browser tab holding it?)")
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


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("info")
    p = sub.add_parser("install")
    p.add_argument("firmware", type=pathlib.Path)
    a = ap.parse_args()
    pad = Pad()
    about = pad.info()
    if about is None:
        sys.exit("the Pocket does not answer: its firmware has no MIDI updater (use tools/pocket.py flash)")
    print(f"SMC-PAD Pocket FM {about['version']}, updater {about['protocol']}, last update: {about['last']}, "
          f"room: {about['largest']} bytes")
    if a.cmd == "info":
        return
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
            print(f"back: SMC-PAD Pocket FM {about['version']}, last update: {about['last']}")
            return
    sys.exit("the Pocket did not come back in 30 s: if its pads are dark it waits in DFU mode; use tools/pocket.py flash")


if __name__ == "__main__":
    main()
