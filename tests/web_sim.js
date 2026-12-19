// SPDX-License-Identifier: MIT
// A Pocket made of 512 KB and the browser APIs the flash page uses (Web MIDI, Web Serial, WebUSB), for web_test.mjs
// (Node) and web_page_test.mjs (a real browser). Its factory firmware is made up: none of M-VAVE's is in here.
import {
  crc16, crc32, pack7, unpack7, parsePacket, makePacket, buildAppArea, readDir, appDirHead, sector0WithAppDir,
  sector0Keystream, sfcEncryptAt,
} from "../web/vendor/pocketinstall.js";

const SIZE = 0x80000, SECTOR = 0x1000, VM = 0x26000;
const put32 = (b, o, v) => new DataView(b.buffer, b.byteOffset).setUint32(o, v, true);
const put16 = (b, o, v) => new DataView(b.buffer, b.byteOffset).setUint16(o, v, true);

function entry(name, offset, size) {
  const b = new Uint8Array(32);
  put32(b, 4, offset);
  put32(b, 8, size);
  b.set(new TextEncoder().encode(name), 16);
  put16(b, 0, crc16(b.subarray(2)));
  return b;
}

/** A factory flash as the factory firmware reads it ("view"). */
export function fakeFactory() {
  const names = [["app_area_head", 0, 0], ["app.bin", 0, 0], ["cfg_tool.bin", 0, 0], ["VM", VM - 0x1000, 0x54000], ["PRCT", 0, VM - 0x1000],
    ["BTIF", 0x7a000, 0x1000], ["USR", 0x76000, 0x7000], ["KEY", 0x7e000, 0x1000], ["END", 0, 0]];
  const raw = new Uint8Array(names.length * 32);
  names.forEach((n, i) => raw.set(entry(...n), i * 32));
  const app = new Uint8Array(142188).map((_, i) => (i * 7 + (i >> 8) * 13) & 0xff);
  const area = buildAppArea(app, new Uint8Array(864).fill(0x5a), readDir(raw), 0x1e00120, [VM - 0x1000, 0x54000], VM - 0x1000);
  const view = new Uint8Array(SIZE).fill(0xff);
  view.set(area, 0x1000);
  view.fill(0x33, 0x7e000, 0x7e200);                    // "calibration"
  // sector 0, as stored: each entry ciphered on its own (the keystream's first 32 bytes)
  const K = sector0Keystream(), s0 = new Uint8Array(SECTOR).fill(0xff);
  [entry("uboot.boot", 0x200, 0x800), entry("app_dir_head", 0x1000, 0x1000)].forEach((e, i) => s0.set(e.map((x, j) => x ^ K[j]), 0x20 + 32 * i));
  view.set(s0.map((x, i) => x ^ K[i]), 0);
  return view;
}

const xorView = (b, vm) => {                            // view <-> raw, written here again on purpose
  const out = Uint8Array.from(b), K = sector0Keystream();
  for (let i = 0; i < SECTOR; i++) out[i] ^= K[i];
  out.set(sfcEncryptAt(b.subarray(0x1000, vm), 0x1000), 0x1000);
  return out;
};

/** The factory firmwares: their MIDI port and their answer to the version query. */
export const MODELS = {
  mvave: { port: "SMC-PAD Pocket", version: "SMC-PAD Pocket_004" },
  donner: { port: "STARRYPAD MINI", version: "STARRYPAD MINI_010" },
};

export class FakePocket {
  constructor({ view = fakeFactory(), vm = VM, model = MODELS.mvave } = {}) {
    this.vm = vm;
    this.model = model;
    this.raw = xorView(view, vm);
    this.mode = "factory";                              // factory | installer | boot | open | off
    this.granted = { usb: false, serial: false };
    this.fault = {};                                    // dropWrite0: lose the answer and the data of the nth sector 0 write
    this.log = [];
    this.listeners = new Set();
    this.delay = 0;
    this.fm = { version: "1.0.0", last: 0 };            // SMC-PAD Pocket FM's updater; version null: one without
  }
  get app() {                                           // what the uboot starts
    return appDirHead(this.raw.subarray(0, SECTOR)).target;
  }
  areaOk(at, vma) {
    const a = sfcEncryptAt(this.raw.subarray(at, at + 0x68000), at), h = readDir(a)[0];
    return h.offset === vma && h.size > 0x120 && h.size <= 0x68000 && crc16(a.subarray(2, 32)) === h.hdrCrc && crc16(a.subarray(0x20, h.size)) === h.dataCrc;
  }
  /** Switch off, unplug, switch on, plug in. */
  powerCycle() {
    this.view = null;
    if (this.app === 0x41000) this.runInstaller();
    if (this.app !== 0x1000) throw new Error("bricked: sector 0 points nowhere");
    const factory = readDir(sfcEncryptAt(this.raw.subarray(0x1000, 0x1200), 0x1000)).find((e) => e.name === "VM").offset === this.vm - 0x1000;
    if (!this.areaOk(0x1000, 0x1e00120)) throw new Error("bricked: nothing valid at 0x1000");
    this.mode = factory ? "factory" : this.areaOk(0x9000, 0x1e08120) ? "open" : "boot";
  }
  runInstaller() {                                      // what fw/boot/install.c checks and does
    if (!this.areaOk(0x41000, 0x1e00120)) throw new Error("bricked: the installer is not valid");
    const s = this.raw.slice(0x43000, 0x4d000), h = new DataView(s.buffer);
    const [magic, ver, off, n, crc, dest, end, hcrc] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => h.getUint32(4 * i, true));
    const pay = s.slice(off, off + n);
    if (magic === 0x49434d53 && ver === 1 && dest === 0x1000 && end === this.vm && hcrc === crc32(s.subarray(0, 28)) && crc === crc32(pay)) {
      this.raw.fill(0xff, 0x1000, end);
      this.raw.set(sfcEncryptAt(pay, 0x1000), 0x1000);
      this.raw.fill(0xff, 0x41000, 0x4d000);
    }
    this.raw.set(sector0WithAppDir(this.raw.slice(0, SECTOR), 0x1000), 0);
  }
  // ------------------------------------------------------------------ Web MIDI (the factory service protocol)
  midiAccess() {
    const pad = this;
    const ports = (dir) => {
      const name = { factory: pad.model.port, open: "SMC-PAD Pocket MIDI" }[pad.mode];
      if (!name) return new Map();
      const port = { name, addEventListener: (_, f) => pad.listeners.add(f), removeEventListener: (_, f) => pad.listeners.delete(f),
        send: (d) => pad.sysex(d) };
      const other = { ...port, name: `MIDI${dir}2 (${name})`, addEventListener() {}, removeEventListener() {}, send() {} };
      return new Map([["1", other], ["0", port]]);
    };
    return { get inputs() { return ports("IN"); }, get outputs() { return ports("OUT"); } };
  }
  sysex(d) {
    if (this.mode === "open" && [0xf0, 0x7d, 0x50, 0x50].every((x, i) => d[i] === x)) return this.update(d.slice(4, -1));
    if (this.mode !== "factory" || d[0] !== 0xf0) return;
    const p = parsePacket(unpack7(Uint8Array.from(d)));
    if (!p || !p.ok) return;
    const b = p.body, u32 = (o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
    const answer = (cmd, body) => setTimeout(() => this.listeners.forEach((f) => f({ data: pack7(makePacket(cmd, body)) })), this.delay);
    const addr = b.length >= 5 ? u32(1) : 0;
    this.log.push([p.cmd, addr]);
    if (p.cmd === 0x11) return answer(0x11, new TextEncoder().encode(this.model.version + "\0"));
    if (p.cmd === 0x23) {
      const n = b[5] | (b[6] << 8) | (b[7] << 16), out = new Uint8Array(8 + n);
      out.set(b.subarray(0, 8));
      this.view ??= xorView(this.raw, this.vm);
      out.set(this.view.subarray(addr, addr + n), 8);
      return answer(0x23, out);
    }
    this.view = null;
    if (p.cmd === 0x21) this.raw.fill(0xff, addr, addr + SECTOR);
    else if (p.cmd === 0x22) {
      if (addr < SECTOR && this.fault.dropWrite0 > 0) { this.fault.dropWrite0--; return; }
      b.subarray(8).forEach((x, i) => { this.raw[addr + i] &= x; });
      if (addr === this.fault.corruptAt) this.raw[addr] ^= 1;
    } else return;
    answer(0, Uint8Array.of(0));
  }
  // ------------------------------------------------------------------ SMC-PAD Pocket FM updating itself (update.h)
  update([code, ...b]) {
    const fm = this.fm, say = (...r) => setTimeout(() => this.listeners.forEach((f) => f({ data: Uint8Array.of(0xf0, 0x7d, 0x50, 0x50, code + 0x40, ...r, 0xf7) })), this.delay);
    const get7 = (x) => x.reduceRight((v, y) => v * 128 + y, 0), put7 = (v, n) => Array.from({ length: n }, (_, i) => Math.floor(v / 2 ** (7 * i)) & 0x7f);
    const largest = 0x71000 - 0x30000;
    if (!fm.version) return;
    this.log.push(["update", code, b.length ? get7(b.slice(0, 3)) : 0]);
    if (code === 0x10) { say(1, fm.last, ...put7(largest, 3), ...new TextEncoder().encode(fm.version)); fm.last = 0; return; }
    if (code === 0x11) {
      const size = get7(b.slice(0, 3)), crc = get7(b.slice(3, 8));
      if (size <= 0x120 || size > largest) { fm.job = null; return say(2); }
      fm.job = { size, crc, data: new Uint8Array(size), next: 0, last: -1 };
      return say(1);
    }
    const job = fm.job;
    if (code === 0x12) {
      const off = get7(b.slice(0, 3)), plain = [];
      for (let i = 3; i < b.length; i += 8) for (let j = 1; j < 8 && i + j < b.length; j++) plain.push(b[i + j] | (((b[i] >> (j - 1)) & 1) << 7));
      if (this.fault.dropAnswer === off) { this.fault.dropAnswer = undefined; job.data.set(plain, off); job.last = off; job.next = off + plain.length; return; }
      if (!job) return say(...put7(off, 3), 9);
      if (off === job.last) return say(...put7(off, 3), 1);
      if (off !== job.next) return say(...put7(off, 3), 6);
      job.data.set(plain, off); job.last = off; job.next = off + plain.length;
      return say(...put7(off, 3), 1);
    }
    if (code === 0x13) {
      if (!job) return say(9);
      fm.job = null;
      if (job.next !== job.size) return say(6);
      if (crc32(job.data) !== job.crc) return say(7);
      if (!this.areaOkPlain(job.data)) return say(8);
      say(1);
      setTimeout(() => {                                // the copy, and the restart: away from USB for a while
        this.mode = "off";
        this.raw.fill(0xff, 0x9000, 0x9000 + ((job.size + 0xfff) & ~0xfff));
        this.raw.set(sfcEncryptAt(job.data, 0x9000), 0x9000);
        fm.last = 1;
        if (fm.after) fm.version = fm.after;          // (the version of what was sent)
        setTimeout(() => { this.mode = "open"; }, 100);
      }, this.delay + 20);
    }
  }
  areaOkPlain(a) {
    const h = readDir(a)[0];
    return h.offset === 0x1e08120 && h.size === a.length && crc16(a.subarray(2, 32)) === h.hdrCrc && crc16(a.subarray(0x20, h.size)) === h.dataCrc;
  }
  // ------------------------------------------------------------------ Web Serial: only the 1200-baud touch
  serial() {
    const pad = this;
    const port = { getInfo: () => ({ usbVendorId: 0x1209, usbProductId: 1 }),
      async open(o) { if (pad.mode !== "open") throw new Error("no port"); this.baud = o.baudRate; },
      async setSignals(s) { if (this.baud === 1200 && s.dataTerminalReady === false) pad.mode = "boot"; }, async close() {} };
    return { async getPorts() { return pad.granted.serial && pad.mode === "open" ? [port] : []; },
      async requestPort() {
        if (pad.mode !== "open") throw Object.assign(new Error("none"), { name: "NotFoundError" });
        pad.granted.serial = true;
        return port;
      } };
  }
  // ------------------------------------------------------------------ WebUSB: the bootloader's DFU
  usb() {
    const pad = this, dev = new FakeDfu(pad);
    return { async getDevices() { return pad.granted.usb && pad.mode === "boot" ? [dev] : []; },
      async requestDevice() {
        if (pad.mode !== "boot") throw Object.assign(new Error("none"), { name: "NotFoundError" });
        pad.granted.usb = true;
        return dev;
      } };
  }
}

class FakeDfu {
  constructor(pad) {
    Object.assign(this, { pad, vendorId: 0x1209, productId: 2, productName: "SMC-PAD bootloader", opened: false, configuration: { configurationValue: 1 }, alt: 0, state: 2 });
  }
  async open() { this.opened = true; }
  async close() { this.opened = false; }
  async claimInterface() {}
  async releaseInterface() {}
  async selectAlternateInterface(_, alt) { this.alt = alt; }
  async controlTransferOut({ request, value }, data) {
    if (this.pad.mode !== "boot") throw new Error("the device was disconnected");
    if (request === 1 && data.length) {
      if (this.alt !== 0) throw new Error("wrong alternate for a write: " + this.alt);
      if (value === 0) this.image = new Uint8Array(0x68000).fill(0xff);
      this.image.set(data, value * 4096);
      this.state = 5;
    } else if (request === 1) {
      this.pad.raw.set(sfcEncryptAt(this.image, 0x9000), 0x9000);
      this.state = 2;
      if (this.pad.areaOk(0x9000, 0x1e08120)) setTimeout(() => { this.pad.mode = "open"; }, 50);
    } else if (request === 6) this.state = 2;
    else if (request === 0) this.pad.mode = this.pad.areaOk(0x9000, 0x1e08120) ? "open" : "boot";
    return { status: "ok" };
  }
  async controlTransferIn({ request, value }, length) {
    if (this.pad.mode !== "boot") throw new Error("the device was disconnected");
    if (request === 3) return { status: "ok", data: new DataView(Uint8Array.of(0, 0, 0, 0, this.state, 0).buffer) };
    if (request !== 2) throw new Error("request " + request);
    if (this.state === 9 && value === 0) return { status: "stall" };    // a new upload without an abort first
    this.state = 9;
    const d = this.alt === 1 ? this.pad.raw.slice(value * 4096, value * 4096 + length) : new TextEncoder().encode("smcpad-boot 0109 test\n");
    return { status: "ok", data: new DataView(d.buffer) };
  }
}

/** A firmware for the open bootloader, for tests. */
export function fakeApp() {
  const t = readDir(fakeFactory().subarray(0x1000, 0x1120));
  return buildAppArea(new Uint8Array(60000).map((_, i) => (i * 3) & 0xff), new Uint8Array(864), t, 0x1e08120, [0x71000, 0x4000], 0x71000);
}
