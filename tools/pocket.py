#!/usr/bin/env python3
"""The Pocket from a computer (Windows, macOS, Linux): install the open bootloader, flash, read the log.

  python tools/pocket.py status
  python tools/pocket.py install            check everything against the pad and stop: nothing is written
  python tools/pocket.py install --write    REPLACES the factory firmware with the open bootloader
  python tools/pocket.py flash build/PocketHost.bin
  python tools/pocket.py log                what the USB host did since power-on (Pocket Pad FM-1's 'l')
  python tools/pocket.py simulate           the install against the backup instead of a pad

Needs: pip install -r tools/requirements.txt; for install, tools/build_base.sh (build/base/) and the backup that
tools/backup_stock.py made of this very pad (backups/).

The install is the base's (open-smc-pad-pocket, host/install_from_stock.py and fw/boot/install.c: read their heads),
with ports found by asking instead of by name, and these checks first: the pad's flash equals the backup, and what
would be written reads back, in a simulation, as the images meant. The factory firmware goes back from the backup with
Pocket Pad FM-1 1.2.0 or later: tools/midi_update.py restore, or the install page (README, "Back to the factory firmware").
"""
import argparse
import glob
import pathlib
import re
import struct
import sys
import time
import zlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
BASE = ROOT / "build" / "base"
sys.path.insert(0, str(ROOT / "tools"))
import backup_stock as B                             # noqa: E402

APP_ID, DFU_ID = (0x1209, 0x0001), (0x1209, 0x0002)
SECTOR, APP_DIR = 0x1000, 0x9000
INSTALL_DIR, STAGE, STAGE_END, DEST = 0x41000, 0x43000, 0x4D000, 0x1000
VM = (0x71000, 0x4000)


def say(*a):
    print(*a, flush=True)


def die(msg):
    sys.exit(f"!! {msg}")


# ------------------------------------------------------------------ the stock firmware's service port

class Pad:
    """The stock firmware's flash over USB-MIDI: 0x23 read, 0x21 erase a sector, 0x22 write (the writes are raw)."""

    def __init__(self):
        import mido
        self.link, self.name = B.find_pad(mido)

    def read(self, addr, n):
        out = b""
        while len(out) < n:
            k = min(256, n - len(out))
            out += self.link.read(addr + len(out), k)
        return out

    def _do(self, cmd, payload):
        self.link.drain()
        self.link.out.send(self.link.mido.Message("sysex", data=B.pack7(B.make_packet(cmd, payload))))
        r = self.link.recv(3.0)                      # a status packet: command 0, one byte, 0 = done
        return bool(r and r[2] and r[0] in (0, cmd) and not (r[1][0] if r[1] else 0)), r

    def write(self, addr, data):
        assert addr % SECTOR == 0
        for a in range(addr, addr + len(data), SECTOR):
            ok, r = self._do(0x21, b"\0" + struct.pack("<I", a))
            if not ok:
                raise RuntimeError(f"erasing {a:#x} failed: {r}")
        for o in range(0, len(data), 1024):
            c = data[o:o + 1024]
            ok, r = self._do(0x22, b"\0" + struct.pack("<I", addr + o) + len(c).to_bytes(3, "little") + c)
            if not ok:
                raise RuntimeError(f"writing {addr + o:#x} failed: {r}")


class SimPad:
    """A pad made of a backup: reads give the view the stock firmware gives, writes are raw."""

    def __init__(self, view, vm):
        self.name, self.vm, self.raw = "simulated", vm, bytearray(B.view_to_raw(view, vm))

    def read(self, addr, n):
        return B.view_to_raw(bytes(self.raw), self.vm)[addr:addr + n]       # (the same XOR both ways)

    def write(self, addr, data):
        for a in range(addr, addr + len(data), SECTOR):
            self.raw[a:a + SECTOR] = b"\xff" * SECTOR
        for i, b in enumerate(data):
            self.raw[addr + i] &= b


# ------------------------------------------------------------------ install

def load_base():
    if not (BASE / "boot.bin").exists():
        die("no build/base: run tools/build_base.sh (WSL) first")
    sys.path.insert(0, str(BASE))
    import jlimage as J
    return J


def load_backup():
    found = sorted(glob.glob(str(ROOT / "backups" / "*_view.bin")))
    if not found:
        die("no backup: run tools/backup_stock.py first")
    view = pathlib.Path(found[-1]).read_bytes()
    report, vm = B.check(view)
    if not report["ok"]:
        die(f"{found[-1]} does not pass its checks")
    return pathlib.Path(found[-1]), view, vm


def make_images(J, pad_dir, cfg, vm):
    """(the installer's area as stored, the staging area, the bootloader's area), from the pad's own directory."""
    boot = J.build_app_area((BASE / "boot.bin").read_bytes(), cfg, pad_dir, entry_vma=0x1E00120, vm=VM, prct_size=VM[0])
    inst = J.build_app_area((BASE / "install.bin").read_bytes(), cfg, pad_dir, entry_vma=0x1E00120,
                            vm=(vm - DEST, pad_dir[3].size), prct_size=vm - DEST)
    hdr = struct.pack("<7I", 0x49434D53, 1, 0x1000, len(boot), zlib.crc32(boot), DEST, vm)
    hdr += struct.pack("<I", zlib.crc32(hdr))
    stage = hdr + b"\xff" * (0x1000 - len(hdr)) + boot
    if INSTALL_DIR + len(inst) > STAGE or STAGE + len(stage) > STAGE_END or DEST + len(boot) > APP_DIR:
        die("an image does not fit its place")
    # stored encrypted: the uboot maps the installer below its own VM entry, so it is fetched through the cipher
    return J.sfc_encrypt_at(inst, INSTALL_DIR), stage, boot


def do_install(J, pad, view, vm, write):
    say("== is this the pad the backup is of?")
    # the firmware up to its VM (vm - DEST: the directory's offsets are flash addresses), not the VM: the factory
    # firmware updates its settings there each time it starts
    for a, n in ((0, 0x2000), (0x7E000, SECTOR), (DEST, vm - 2 * DEST if write else 0x2000)):
        if pad.read(a, n) != view[a:a + n]:
            die(f"the pad's flash at {a:#x} is not what the backup has: make a new one (tools/backup_stock.py)")
    say(f"   yes ({'all of the firmware' if write else 'a sample'} compared)")
    ks = J.sector0_keystream()
    phys = bytes(x ^ y for x, y in zip(pad.read(0, SECTOR), ks))
    _, boot_dir = J.sector0_app_dir_head(phys)
    if boot_dir != DEST:
        die(f"sector 0 boots {boot_dir:#x}, not {DEST:#x}")
    pad_dir = J.read_dir(pad.read(DEST, 0x120))
    cfg = pad.read(DEST + pad_dir[2].offset, pad_dir[2].size)
    inst, stage, _ = make_images(J, pad_dir, cfg, vm)
    used = pad.read(INSTALL_DIR, STAGE_END - INSTALL_DIR)
    if used.count(0xFF) != len(used):
        die(f"{INSTALL_DIR:#x}..{STAGE_END:#x} is not blank")
    new0 = J.sector0_with_app_dir(phys, INSTALL_DIR)
    say(f"   installer {len(inst)} bytes at {INSTALL_DIR:#x}, staging {len(stage)} at {STAGE:#x} (blank now), "
        f"{sum(x != y for x, y in zip(phys, new0))} bytes of sector 0")
    if not write:
        say("== nothing was written (install --write does it)")
        return
    say("== writing the installer and the staging area (free flash)")
    pad.write(INSTALL_DIR, inst)
    pad.write(STAGE, stage)
    if pad.read(INSTALL_DIR, len(inst)) != inst or pad.read(STAGE, len(stage)) != stage:
        die("they did not read back. The factory firmware is untouched: power-cycle and it runs as before")
    say("   read back OK")
    say("== pointing sector 0 at the installer: do not unplug or switch off")

    def sector0():
        return bytes(x ^ y for x, y in zip(pad.read(0, SECTOR), ks))
    err = None
    try:
        pad.write(0, new0)
        if sector0() == new0:
            say("   sector 0 OK")
            return
        err = "it did not read back as written"
    except RuntimeError as e:
        err = str(e)
    for _ in range(5):
        say(f"!! {err}: putting the original back")
        try:
            pad.write(0, phys)
            if sector0() == phys:
                die("the original sector 0 is back: the pad is as it was")
        except RuntimeError as e:
            err = str(e)
    die("SECTOR 0 COULD NOT BE RESTORED. Leave the pad switched on and plugged in, and keep this output")


def check_simulated(J, sim, view, vm):
    """What fw/boot/install.c and the uboot will check, on the simulated flash."""
    raw = bytes(sim.raw)
    assert J.sector0_app_dir_head(raw[:SECTOR])[1] == INSTALL_DIR
    others = [(e, f) for (_, e), (_, f) in zip(J.sector0_entries(raw[:SECTOR]),
                                               J.sector0_entries(B.view_to_raw(view, vm)[:SECTOR])) if e != f]
    assert len(others) == 1 and len(J.sector0_entries(raw[:SECTOR])) == len(
        J.sector0_entries(B.view_to_raw(view, vm)[:SECTOR]))
    assert raw[vm:INSTALL_DIR] == view[vm:INSTALL_DIR] and raw[STAGE_END:] == view[STAGE_END:]
    assert raw[DEST:vm] == B.view_to_raw(view, vm)[DEST:vm]

    def area_ok(a, entry):
        size = struct.unpack_from("<I", a, 8)[0]
        hc, dc, off = struct.unpack_from("<HHI", a)
        return hc == J.crc16(a[2:32]) and dc == J.crc16(a[0x20:size]) and off == entry
    assert area_ok(J.sfc_encrypt_at(raw[INSTALL_DIR:STAGE], INSTALL_DIR), 0x1E00120)
    h = raw[STAGE:STAGE + 32]
    magic, ver, off, n, crc, dest, end, hcrc = struct.unpack("<8I", h)
    pay = raw[STAGE + off:STAGE + off + n]
    assert (magic, ver, dest, end) == (0x49434D53, 1, DEST, vm) and hcrc == zlib.crc32(h[:28]) and crc == zlib.crc32(pay)
    assert area_ok(pay, 0x1E00120)
    return pay


def simulate():
    J = load_base()
    path, view, vm = load_backup()
    sim = SimPad(view, vm)
    do_install(J, sim, view, vm, write=True)
    check_simulated(J, sim, view, vm)
    say(f"== simulated on {path.name}: every check of the installer and the uboot passes, nothing else changed")


def install(write):
    J = load_base()
    path, view, vm = load_backup()
    if not write:
        simulate()
    pad = Pad()
    say(f"== {pad.name} on {pad.link.name!r}; backup {path.name}")
    do_install(J, pad, view, vm, write)
    if not write:
        return
    say("\n>> Switch the pad off, UNPLUG it (the switch does not cut USB power), switch it on, plug it in again.\n"
        "   The installer takes a few seconds, the pads stay dark, then the bootloader shows up here.")
    if not wait_for(lambda: dfu_open(), 300):
        die("no bootloader (1209:0002) within 5 minutes: is the cable in?")
    say("== the bootloader is up. Next: python tools/pocket.py flash build/PocketHost.bin")


# ------------------------------------------------------------------ the open firmware: DFU and the console

def wait_for(f, seconds):
    end = time.time() + seconds
    while time.time() < end:
        r = f()
        if r:
            return r
        time.sleep(0.5)
    return None


def dfu_open():
    import libusb_package
    import usb.core
    return usb.core.find(idVendor=DFU_ID[0], idProduct=DFU_ID[1], backend=libusb_package.get_libusb1_backend(),
                         custom_match=lambda d: "SMC-PAD" in (d.product or ""))


def console_port():
    """The open firmware's serial port. Its USB ID is a shared test ID that FM-1 firmwares use too, and Windows does not
    give a port's product name: so the Pocket's MIDI port must be there as well, and nothing else with that ID."""
    import mido
    from serial.tools import list_ports
    ports = [p.device for p in list_ports.comports() if (p.vid, p.pid) == APP_ID]
    if not ports or not any(re.search(r"smc-pad pocket (midi|open fw)", n, re.I) for n in mido.get_input_names()):
        return None
    if len(ports) > 1:
        die(f"{ports} all have the Pocket's USB ID (an FM-1?): unplug the others")
    return ports[0]


class Dfu:
    IDLE, DNLOAD_IDLE, ERROR = 2, 5, 10

    def __init__(self, dev):
        self.dev = dev
        dev.set_configuration()

    def alt(self, n):
        self.dev.set_interface_altsetting(0, n)

    def status(self):
        s = self.dev.ctrl_transfer(0xA1, 3, 0, 0, 6, 5000)
        return s[0], s[1] | s[2] << 8 | s[3] << 16, s[4]

    def settle(self, want):
        for _ in range(500):
            st, ms, state = self.status()
            if st:
                self.dev.ctrl_transfer(0x21, 4, 0, 0, None)         # CLRSTATUS
                die(f"the bootloader refused: status {st}, state {state}. It stays in DFU: flash again")
            if state in want:
                return
            time.sleep(ms / 1000)
        die("the bootloader does not settle")

    def upload(self, limit=None):
        out, n = b"", 0
        while limit is None or len(out) < limit:
            b = bytes(self.dev.ctrl_transfer(0xA1, 2, n, 0, 4096, 5000))
            out, n = out + b, n + 1
            if len(b) < 4096:
                break
        else:
            self.dev.ctrl_transfer(0x21, 6, 0, 0, None)             # ABORT: back to idle
        return out

    def download(self, data):
        for n in range(0, len(data), 4096):
            self.dev.ctrl_transfer(0x21, 1, n // 4096, 0, data[n:n + 4096], 10000)
            self.settle((self.DNLOAD_IDLE,))
            print(f"\r   {min(n + 4096, len(data)) * 100 // len(data)} %", end="", flush=True)
        print()
        self.dev.ctrl_transfer(0x21, 1, (len(data) + 4095) // 4096, 0, None, 10000)
        self.settle((self.IDLE,))


def to_bootloader():
    dev = dfu_open()
    if dev:
        return dev
    port = console_port()
    if not port:
        die("neither the bootloader nor the open firmware is on USB")
    import serial
    say(f"== asking the firmware on {port} for the bootloader")
    try:
        s = serial.Serial(port, 1200)                # the "1200-baud touch": open, then close at 1200
        s.dtr = True
        time.sleep(0.2)
        s.dtr = False
        time.sleep(0.2)
        s.close()
    except serial.SerialException:
        pass                                         # (it goes away under us)
    return wait_for(dfu_open, 15) or die("it did not come up: hold the bottom row's two end pads while switching on")


def flash(path):
    data = pathlib.Path(path).read_bytes()
    J16 = B.crc16
    hc, dc, entry, size = struct.unpack_from("<HHII", data)
    if len(data) != size or hc != J16(data[2:32]) or dc != J16(data[0x20:size]) or entry != 0x1E08120:
        die(f"{path} is not a sketch built for the bootloader")
    d = Dfu(to_bootloader())
    d.alt(2)
    say("== " + d.upload().decode("ascii", "replace").strip())
    d.alt(0)
    say(f"== writing {path} ({len(data)} bytes)")
    d.download(data)
    say("   checked by the bootloader; it starts the firmware by itself")
    port = wait_for(console_port, 15)
    say(f"== running, console on {port}" if port else "!! the firmware did not show up on USB")


def log():
    import serial
    port = console_port() or die("the open firmware is not on USB")
    with serial.Serial(port, 115200, timeout=0.5) as s:
        s.dtr = True
        time.sleep(0.2)
        s.reset_input_buffer()
        s.write(b"l")
        end = time.time() + 5
        while time.time() < end:
            line = s.readline().decode("ascii", "replace").rstrip()
            if line == "end":
                return
            if line:
                say(line)
    die("no answer (does it run Pocket Pad FM-1?)")


def status():
    import mido
    if dfu_open():
        d = Dfu(dfu_open())
        d.alt(2)
        say("bootloader: " + d.upload().decode("ascii", "replace").strip())
    elif console_port():
        say(f"open firmware, console on {console_port()}")
    else:
        link, name = B.find_pad(mido)
        say(f"factory firmware {name!r} on {link.name!r}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for c in ("status", "log", "simulate"):
        sub.add_parser(c)
    sub.add_parser("install").add_argument("--write", action="store_true")
    sub.add_parser("flash").add_argument("file")
    a = ap.parse_args()
    {"status": status, "log": log, "simulate": simulate, "install": lambda: install(a.write),
     "flash": lambda: flash(a.file)}[a.cmd]()


if __name__ == "__main__":
    main()
