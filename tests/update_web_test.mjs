// The page's side of updating over MIDI (web/js/update.js) against the fake Pocket of web_sim.js. The firmware's side
// is in update_test.cpp and update_midi_test.mjs.   node --test tests/update_web_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as U from "../web/js/update.js";
import { PresetLink } from "../web/js/presets.js";
import { FakePocket, fakeApp } from "./web_sim.js";
import { sfcEncryptAt, readDir } from "../web/vendor/pocketinstall.js";

const running = () => Object.assign(new FakePocket(), { mode: "open" });
const linkTo = (pad) => new PresetLink(...PresetLink.ports(pad.midiAccess()));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pieces = (pad) => pad.log.filter((l) => l[0] === "update" && l[1] === 0x12).map((l) => l[2]);

test("the fake firmware is a whole app area, as the Pocket checks", () => {
  const fw = fakeApp();
  assert.equal(readDir(fw)[0].size, fw.length);
});

test("pack7 is what update.h unpacks; numbers in 7 bits", () => {
  const b = Uint8Array.from({ length: 512 }, (_, i) => (i * 37) & 0xff), p = U.pack7(b);
  assert.equal(p.length, 586);
  assert.ok(p.every((x) => x < 0x80));
  const back = [];
  for (let i = 0; i < p.length; i += 8) for (let j = 1; j < 8 && i + j < p.length; j++) back.push(p[i + j] | (((p[i] >> (j - 1)) & 1) << 7));
  assert.deepEqual(back, [...b]);
  assert.equal(U.get7(U.put7(0x41000, 3)), 0x41000);
  assert.equal(U.get7(U.put7(0xfedcba98, 5)), 0xfedcba98);
  assert.equal(U.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("info: the version, the room, and how the last update went", async () => {
  const pad = running(), l = linkTo(pad);
  assert.deepEqual(await U.info(l), { protocol: 1, last: 0, largest: 0x41000, version: "1.0.0" });
  pad.fm.version = null;
  assert.equal(await U.info(l, 200), null, "a firmware without the updater does not answer");
});

test("the port is found under the names macOS and Linux give it, and not taken for the factory firmware", async () => {
  const C = await import("../web/js/core.js");
  for (const openName of ["SMC-PAD Pocket MIDI", "M-Vave SMC-PAD Pocket open fw", "M-Vave SMC-PAD Pocket open fw MIDI 1"]) {
    const pad = Object.assign(new FakePocket({ openName }), { mode: "open" }), access = pad.midiAccess();
    assert.ok(C.openPort(access), openName);
    assert.ok(PresetLink.ports(access), openName);
    assert.deepEqual((await U.info(linkTo(pad))).version, "1.0.0", openName);
    assert.equal(await C.findFactory(access), null, openName);
  }
});

test("install: in order, with progress; the Pocket restarts into it and says so", async () => {
  const pad = running(), l = linkTo(pad), fw = fakeApp(), seen = [];
  await U.install(l, fw, (f) => seen.push(f));
  assert.deepEqual(pieces(pad), Array.from({ length: Math.ceil(fw.length / U.CHUNK) }, (_, i) => i * U.CHUNK));
  assert.equal(seen[0], 0);
  assert.equal(seen.at(-1), 1);
  assert.ok(seen.every((f, i) => !i || f >= seen[i - 1]));
  await sleep(200);
  assert.equal(pad.mode, "open");
  assert.ok(pad.areaOk(0x9000, 0x1e08120));
  assert.deepEqual(pad.raw.subarray(0x9000, 0x9000 + fw.length), sfcEncryptAt(fw, 0x9000));
  assert.equal((await U.info(l)).last, 1);
});

test("a lost answer: the same piece again, taken once", async () => {
  const pad = running(), l = linkTo(pad), fw = fakeApp();
  pad.fault.dropAnswer = 3 * U.CHUNK;
  await U.install(l, fw);
  const p = pieces(pad);
  assert.deepEqual(p.filter((o) => o === 3 * U.CHUNK).length, 2);
  await sleep(200);
  assert.deepEqual(pad.raw.subarray(0x9000, 0x9000 + fw.length), sfcEncryptAt(fw, 0x9000));
});

test("refusals: old firmware, too big, damaged; nothing is copied", async () => {
  const pad = running(), l = linkTo(pad), fw = fakeApp(), before = pad.raw.slice(0x9000, 0x9100);
  await assert.rejects(U.install(l, new Uint8Array(0x42000)), (e) => e instanceof U.UpdateError && e.code === 2);
  assert.equal(pieces(pad).length, 0, "too big: not even begun");
  const bad = Uint8Array.from(fw); bad.set([1, 2, 3], 0x100);
  await assert.rejects(U.install(l, bad), (e) => e.code === 8 && /not a Pocket Pad FM-1 firmware/.test(e.message));
  pad.fm.version = null;
  await assert.rejects(U.install(l, fw), (e) => e.code === "old");
  await sleep(100);
  assert.deepEqual(pad.raw.slice(0x9000, 0x9100), before);
  assert.equal(pad.mode, "open");
});
