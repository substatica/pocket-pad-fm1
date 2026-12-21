// The page's side of putting the factory firmware back (web/js/restore.js) against the fake Pocket of web_sim.js: the
// backup's checks, the pad's checks, the messages, and reading the factory firmware back. The firmware's side is in
// restore_test.cpp and restore_midi_test.mjs.   node --test tests/restore_web_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../web/js/restore.js";
import * as C from "../web/js/core.js";
import { PresetLink } from "../web/js/presets.js";
import { FakePocket, fakeFactory } from "./web_sim.js";
import { readDir, crc16 } from "../web/vendor/pocketinstall.js";
import { crc32 } from "../web/js/update.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const restoreBin = () => {                                 // a made-up installer, with the tag the firmware looks for
  const b = new Uint8Array(2564).map((_, i) => (i * 11) & 0xff);
  b.set(new TextEncoder().encode("PPFR installer 1"), 0x8a);
  return b;
};

/** A pad that had Pocket Pad FM-1 installed: its factory flash kept as a backup, then 0x1000..0x75000 written over. */
async function installedPad(view = fakeFactory()) {
  const raw = C.viewToRaw(view, 0x26000);
  const zip = await C.packBackup({ version: "SMC-PAD Pocket_004", raw, view });
  const pad = new FakePocket({ view });
  pad.raw.fill(0x42, 0x1000, 0x31000);                     // the bootloader and Pocket Pad FM-1
  pad.raw.fill(0x17, 0x71000, 0x72000);                    // its settings
  Object.assign(pad, { mode: "open" });
  pad.fm.version = "1.3.0";
  return { pad, zip, raw, view };
}
const linkTo = (pad) => new PresetLink(...PresetLink.ports(pad.midiAccess()));
const sent = (pad, code) => pad.log.filter((l) => l[0] === "restore" && l[1] === code);

async function deflatedZip(files) {                        // as a ZIP tool might pack a backup again
  const enc = new TextEncoder(), parts = [], central = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const packed = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    const n = enc.encode(name), local = new Uint8Array(30 + n.length), c = new Uint8Array(46 + n.length);
    const lv = new DataView(local.buffer), cv = new DataView(c.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, packed.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, n.length, true); local.set(n, 30);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, packed.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, n.length, true); cv.setUint32(42, at, true); c.set(n, 46);
    parts.push(local, packed);
    central.push(c);
    at += local.length + packed.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0), end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, central.length, true); ev.setUint16(10, central.length, true);
  ev.setUint32(12, size, true); ev.setUint32(16, at, true);
  return new Uint8Array(await new Blob([...parts, ...central, end]).arrayBuffer());
}

test("the backup: opened, checked, its image is the factory app area", async () => {
  const { zip, view } = await installedPad();
  const b = await R.openBackup(zip);
  assert.deepEqual(b.image, view.subarray(0x1000, 0x26000));
  assert.equal(b.version, "SMC-PAD Pocket_004");
  const files = await R.unzip(zip);
  const again = await R.openBackup(await deflatedZip(files));
  assert.deepEqual(again.image, b.image, "a backup packed again with deflate opens too");
});

test("backups that cannot be used: after the install, damaged, another layout", async () => {
  const view = fakeFactory(), raw = C.viewToRaw(view, 0x26000);
  const reject = async (zip, re) => assert.rejects(R.openBackup(zip), (e) => e instanceof R.RestoreError && re.test(e.message));
  await reject(await C.packBackup({ version: "x", raw }), /made after the first install/);
  await reject(new Uint8Array(100), /not a ZIP/);
  const files = await R.unzip(await C.packBackup({ version: "x", raw, view }));
  files["raw.bin"] = Uint8Array.from(files["raw.bin"]); files["raw.bin"][0x5000] ^= 1;
  await reject(C.zip(files), /does not match the checksum/);
  const used = Uint8Array.from(view); used.fill(0, 0x40000, 0x40010);
  await reject(await C.packBackup({ version: "x", raw: C.viewToRaw(used, 0x26000), view: used }), /used where the factory firmware's is empty/);
  const other = Uint8Array.from(view); other[0x2000] ^= 1;
  await reject(await C.packBackup({ version: "x", raw: C.viewToRaw(other, 0x26000), view: other }), /does not pass its own checks/);
  const mixed = Uint8Array.from(raw); mixed[0x3000] ^= 1;
  await reject(await C.packBackup({ version: "x", raw: mixed, view }), /not the same flash/);
});

test("the installer area: for 0x1000, whole, with the backup's directory; an untagged one is refused", async () => {
  const { view } = await installedPad();
  const a = R.installerArea(view, restoreBin()), d = readDir(a);
  assert.equal(d[0].offset, 0x1e00120);
  assert.equal(d[0].size, a.length);
  assert.ok(a.length <= 0x1000, "one sector");
  assert.equal(crc16(a.subarray(0x20, d[0].size)), d[0].dataCrc);
  assert.ok(R.tagged(a));
  assert.throws(() => R.installerArea(view, new Uint8Array(2000)), (e) => e.code === 12);
});

test("a whole restore: checked, sent, handed over; the factory firmware comes back as the backup", async () => {
  const { pad, zip, raw, view } = await installedPad(), l = linkTo(pad), seen = [];
  const backup = await R.openBackup(zip);
  await R.restore(l, backup, restoreBin(), (f) => seen.push(f));
  l.close();
  assert.equal(seen.at(-1), 1);
  assert.ok(seen.every((f, i) => !i || f >= seen[i - 1]), "progress only goes up");
  assert.equal(sent(pad, 0x16).filter((m) => m[2] === 1).length, 0x25000 / 512, "every piece of the image");
  for (let i = 0; i < 50 && pad.mode !== "factory"; i++) await sleep(20);
  assert.equal(pad.mode, "factory");
  const f = await C.findFactory(pad.midiAccess());
  assert.ok(f, "the factory firmware answers");
  assert.deepEqual(await R.verify(f.link, view), []);
  f.link.close();
  assert.deepEqual(pad.raw.subarray(0, 0x25000), raw.subarray(0, 0x25000), "sector 0 and the firmware: the backup, byte for byte");
  assert.deepEqual(pad.raw.subarray(0x26000), raw.subarray(0x26000), "the rest: the backup, byte for byte");
  assert.notDeepEqual(pad.raw.subarray(0x25000, 0x26000), raw.subarray(0x25000, 0x26000), "the factory firmware updated its settings, which verify leaves out");
});

test("another pad's backup of the same model does; the other model's is refused on its first piece", async () => {
  const pack = async (v) => R.openBackup(await C.packBackup({ version: "x", raw: C.viewToRaw(v, 0x26000), view: v }));
  const same = await installedPad(), sameView = fakeFactory();
  sameView.fill(0x44, 0x7e000, 0x7e100);                                                 // another pad's calibration
  let l = linkTo(same.pad);
  await R.restore(l, await pack(sameView), restoreBin());
  l.close();
  for (let i = 0; i < 50 && same.pad.mode !== "factory"; i++) await sleep(20);
  assert.equal(same.pad.mode, "factory");
  assert.deepEqual(same.pad.raw.subarray(0x7e000, 0x7f000), same.raw.subarray(0x7e000, 0x7f000), "its own calibration kept");

  const mine = await installedPad();
  l = linkTo(mine.pad);
  await assert.rejects(R.restore(l, await pack(fakeFactory({ other: true })), restoreBin()), (e) => e.code === 16 && /other model/.test(e.message));
  assert.equal(sent(mine.pad, 0x16).length, 1, "one piece, then refused");
  assert.equal(sent(mine.pad, 0x17).length, 0);
  l.close();
  assert.equal(mine.pad.mode, "open");
});

test("refused before anything is sent: a firmware without it, no room", async () => {
  const mine = await installedPad();
  const l = linkTo(mine.pad);
  const backup = await R.openBackup(mine.zip);
  mine.pad.fault.noRoom = true;
  await assert.rejects(R.restore(l, backup, restoreBin()), (e) => e.code === 10);
  mine.pad.fault.noRoom = false;
  mine.pad.fm.restore = false;
  await assert.rejects(R.restore(l, backup, restoreBin()), (e) => e.code === "old" && /latest Pocket Pad FM-1/.test(e.message));
  assert.equal(sent(mine.pad, 0x15).length, 0, "nothing begun");
  l.close();
  assert.equal(mine.pad.mode, "open");
});

test("the pad's own answer to go is shown; it stays as it was", async () => {
  const { pad, zip } = await installedPad(), l = linkTo(pad), before = pad.raw.slice();
  pad.fault.go = 14;
  await assert.rejects(R.restore(l, await R.openBackup(zip), restoreBin()), (e) => e.code === 14 && /undone/.test(e.message));
  l.close();
  await sleep(100);
  assert.equal(pad.mode, "open");
  assert.deepEqual(pad.raw, before);
});

test("the pad's data sectors that differ from the backup", async () => {
  const { raw } = await installedPad();
  const crcs = Array.from({ length: 11 }, (_, i) => crc32(raw.subarray(0x75000 + i * 0x1000, 0x76000 + i * 0x1000)));
  assert.deepEqual(R.dataDiffers(raw, crcs), []);
  crcs[9] ^= 1;
  assert.deepEqual(R.dataDiffers(raw, crcs), [0x7e000]);   // (for information: the restore does not refuse it)
});
