#!/usr/bin/env python3
"""Back up the factory flash of an M-VAVE SMC-PAD Pocket over USB-MIDI. READ-ONLY.

Only two of the stock firmware's SINCO service commands are ever sent: 0x11 (name / version) and
0x23 (flash read). Nothing here can erase, write or reboot the pad.

The 512 KB flash is read twice and the passes compared. The result is checked against the CRCs in
the pad's own flash directories, then saved as:

  <name>_view.bin   what the CPU sees (what 0x23 returns): the app area is plain text
  <name>_raw.bin    the bytes physically in the flash chip, rebuilt from the view; the form needed to
                    write the factory firmware back
  <name>.json       version, USB port, sizes, SHA-256s and CRC results

These files are M-VAVE's firmware plus this unit's calibration: keep them local, do not publish.

Protocol, flash layout and ciphers: open-smc-pad / open-smc-pad-pocket (MIT; docs/sinco-protocol.md,
docs/flash-layout.md, host/jlimage.py). Written fresh from those descriptions.

Usage:  python tools/backup_stock.py [--out backups] [--query-only]
Needs:  pip install mido python-rtmidi
"""
import argparse
import datetime
import hashlib
import json
import pathlib
import re
import struct
import sys
import time

FLASH_SIZE = 0x80000
SECTOR = 0x1000
APP_DIR = 0x1000                # the stock app area's directory
CHUNK = 256
CHIPKEY = 0x980F
ENTRY = 32
CMD_QUERY, CMD_READ = 0x11, 0x23
ALLOWED = {CMD_QUERY, CMD_READ}  # enforced in Link.send


# ---------------------------------------------------------------- protocol
def pack7(data):
    out, acc, bits = [], 0, 0
    for b in data:
        acc |= b << bits
        bits += 8
        while bits >= 7:
            out.append(acc & 0x7F)
            acc >>= 7
            bits -= 7
    if bits:
        out.append(acc & 0x7F)
    return out


def unpack7(data):
    out, acc, bits = bytearray(), 0, 0
    for b in data:
        acc |= (b & 0x7F) << bits
        bits += 7
        while bits >= 8:
            out.append(acc & 0xFF)
            acc >>= 8
            bits -= 8
    return bytes(out)


def make_packet(cmd, payload=b""):
    return (b"\x00\x59" + bytes([cmd]) + len(payload).to_bytes(3, "little") + payload
            + bytes([~sum(payload) & 0xFF]))


def parse_packet(p):
    """(cmd, payload, checksum ok), or None when it is not a SINCO packet."""
    if len(p) < 7 or p[:2] != b"\x00\x59":
        return None
    n = int.from_bytes(p[3:6], "little")
    body = p[6:6 + n]
    return p[2], body, len(p) > 6 + n and p[6 + n] == (~sum(body) & 0xFF)


class Link:
    def __init__(self, mido, in_name, out_name):
        self.mido, self.name = mido, in_name
        self.inp = mido.open_input(in_name)
        self.out = mido.open_output(out_name)

    def close(self):
        self.inp.close()
        self.out.close()

    def send(self, cmd, payload=b""):
        if cmd not in ALLOWED:
            raise RuntimeError(f"refusing to send command {cmd:#x}: this tool is read-only")
        self.out.send(self.mido.Message("sysex", data=pack7(make_packet(cmd, payload))))

    def recv(self, timeout):
        end = time.time() + timeout
        while time.time() < end:
            for m in self.inp.iter_pending():
                if m.type == "sysex":
                    r = parse_packet(unpack7(m.data))
                    if r:
                        return r
            time.sleep(0.0005)
        return None

    def drain(self):
        while self.recv(0.03):
            pass

    def query(self):
        self.drain()
        self.send(CMD_QUERY)
        r = self.recv(1.0)
        if not r or r[0] != CMD_QUERY or not r[2]:
            return None
        return r[1].split(b"\0")[0].decode("ascii", "replace")

    def read(self, addr, n):
        payload = b"\0" + struct.pack("<I", addr) + n.to_bytes(3, "little")
        for _ in range(5):
            self.send(CMD_READ, payload)
            r = self.recv(1.0)
            if r and r[0] == CMD_READ and r[2] and r[1][:8] == payload and len(r[1]) == 8 + n:
                return r[1][8:]
            if r and r[0] != CMD_READ:
                raise RuntimeError(f"the pad refused a read at {addr:#x}: cmd {r[0]:#x} {r[1][:16].hex()}")
            self.drain()
        raise RuntimeError(f"no valid answer reading {addr:#x}")


def find_pad(mido):
    """The pad's service port answers the query; on Windows the ports are not called 'Private'."""
    def key(n):                     # the same port's IN and OUT names, without MIDIIN/MIDIOUT and the index
        return re.sub(r"\s\d+$", "", n).replace("MIDIIN", "").replace("MIDIOUT", "")
    outs = {key(n): n for n in mido.get_output_names()}
    for i in mido.get_input_names():
        if not re.search(r"smc-pad|sinco|starrypad", i, re.I) or key(i) not in outs:
            continue
        link = Link(mido, i, outs[key(i)])
        name = link.query()
        if name:
            return link, name
        link.close()
    raise SystemExit("no SMC-PAD answered on its service port (close MIDI apps / DAWs and retry); "
                     f"inputs: {mido.get_input_names()}")


def read_all(link, label):
    data, t0 = bytearray(), time.time()
    for addr in range(0, FLASH_SIZE, CHUNK):
        data += link.read(addr, CHUNK)
        if addr % 0x8000 == 0:
            print(f"  {label}: {addr * 100 // FLASH_SIZE:3d} %", file=sys.stderr, flush=True)
    print(f"  {label}: 100 %, {time.time() - t0:.0f} s", file=sys.stderr, flush=True)
    return bytes(data)


# ---------------------------------------------------------------- image
def crc16(data, crc=0):             # CCITT, poly 0x1021, init 0
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def enc(data, key):                 # JieLi's ENC stream, symmetric
    out = bytearray(data)
    for i in range(len(out)):
        out[i] ^= key & 0xFF
        key = ((key << 1) ^ (0x1021 if key & 0x8000 else 0)) & 0xFFFF
    return bytes(out)


def view_to_raw(view, vm):
    """Sector 0: XOR the 256-byte keystream. APP_DIR..vm: SFC encryption in 32-byte blocks. Above: as is."""
    raw = bytearray(view)
    for o in range(0, SECTOR, 256):
        raw[o:o + 256] = enc(view[o:o + 256], 0xFFFF)
    for o in range(APP_DIR, vm, 32):
        raw[o:o + 32] = enc(view[o:o + 32], CHIPKEY ^ ((o - APP_DIR) >> 2) & 0xFFFF)
    return bytes(raw)


def entry(b):
    hcrc, dcrc, off, size, attr, _, index = struct.unpack_from("<HHIIBBH", b)
    return {"name": b[16:32].split(b"\0")[0].split(b"\xff")[0].decode("ascii", "replace"),
            "offset": off, "size": size, "data_crc": dcrc, "index": index,
            "hdr_ok": crc16(b[2:32]) == hcrc}


def check(view):
    """(report, VM start): every directory header CRC, and the data CRC of each file in the app area."""
    files = [entry(view[APP_DIR + i * ENTRY:APP_DIR + (i + 1) * ENTRY]) for i in range(9)]
    vm = next((APP_DIR + f["offset"] for f in files if f["name"] == "VM" and f["hdr_ok"]), None)
    if vm is None or vm % SECTOR or not APP_DIR < vm < FLASH_SIZE:
        raise SystemExit("no valid VM entry in the app directory: not the layout this tool knows "
                         f"(the view dump is kept). Entries: {files}")
    head = files[0]
    head["data_ok"] = crc16(view[APP_DIR + 0x20:APP_DIR + head["size"]]) == head["data_crc"]
    for f in files[1:3]:
        a = APP_DIR + f["offset"]
        f["data_ok"] = crc16(view[a:a + f["size"]]) == f["data_crc"]
    raw0 = view_to_raw(view, vm)[:SECTOR]
    top = []
    for o in range(0x20, 0x200, ENTRY):     # the stored file list, each entry ciphered on its own
        e = entry(enc(raw0[o:o + ENTRY], 0xFFFF))
        if not e["hdr_ok"]:
            break
        top.append(e)
    ok = (head["data_ok"] and all(f["hdr_ok"] and f["data_ok"] for f in files[:3])
          and any(e["name"].startswith("app_dir_head") and e["offset"] == APP_DIR for e in top))
    return {"ok": ok, "app_directory": files, "sector0_files": top}, vm


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default="backups")
    ap.add_argument("--query-only", action="store_true", help="print the firmware version and stop")
    a = ap.parse_args()
    import mido

    link, version = find_pad(mido)
    print(f"{version!r} on port {link.name!r}")
    if a.query_only:
        return 0
    one = read_all(link, "pass 1")
    two = read_all(link, "pass 2")
    link.close()
    diff = sorted({i // SECTOR * SECTOR for i in range(FLASH_SIZE) if one[i] != two[i]})

    out = pathlib.Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    stem = out / (re.sub(r"\W+", "_", version).strip("_") + datetime.datetime.now().strftime("_%Y%m%d_%H%M%S"))
    view_p, raw_p, json_p = (stem.with_name(stem.name + s) for s in ("_view.bin", "_raw.bin", ".json"))
    view_p.write_bytes(one)                 # kept whatever the checks say
    report, vm = check(one)
    raw = view_to_raw(one, vm)
    raw_p.write_bytes(raw)
    good = report["ok"] and not diff
    json_p.write_text(json.dumps({
        "version": version, "port": link.name, "taken": datetime.datetime.now().isoformat(timespec="seconds"),
        "flash_size": FLASH_SIZE, "vm_start": vm, "passes_identical": not diff, "sectors_differing": diff,
        "verified": good, "sha256": {view_p.name: hashlib.sha256(one).hexdigest(),
                                     raw_p.name: hashlib.sha256(raw).hexdigest()},
        **report}, indent=1))
    print(f"passes identical: {not diff}" + (f"; sectors differing: {[hex(s) for s in diff]}" if diff else ""))
    for f in report["app_directory"][:3]:
        print(f"  {f['name']:<16} {f['size']:>7} bytes  header {'ok' if f['hdr_ok'] else 'BAD'}  "
              f"data {'ok' if f['data_ok'] else 'BAD'}")
    print(f"  sector 0 files: {[e['name'] for e in report['sector0_files']]}; VM at {vm:#x}")
    print(f"{'VERIFIED' if good else 'NOT VERIFIED'}: {view_p}, {raw_p}, {json_p}")
    return 0 if good else 1


if __name__ == "__main__":
    sys.exit(main())
