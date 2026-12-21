// Updating over MIDI: the page's messages (web/js/update.js) against the real sketch and update.h in the simulator,
// whose flash is a file (POCKET_FLASH).   bash tests/build_sim.sh (Linux or WSL), then  node --test tests/update_midi_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as U from "../web/js/update.js";
import { sfcEncryptAt } from "../web/vendor/pocketinstall.js";

const root = fileURLToPath(new URL("../", import.meta.url)), bin = path.join(root, "build", "sim-PocketHost");
const fwPath = path.join(root, "build", "PocketHost.bin");
const skip = !fs.existsSync(bin) ? "no build/sim-PocketHost: run tests/build_sim.sh"
  : !fs.existsSync(fwPath) ? "no build/PocketHost.bin" : false;
const win = process.platform === "win32";
const lin = (p) => (win ? p.replace(/^(\w):/, (_, d) => `/mnt/${d.toLowerCase()}`).replaceAll("\\", "/") : p);
const HEAD = [0xf0, 0x7d, 0x50, 0x50];
const hex = (m) => (m.raw ?? [...HEAD, ...m, 0xf7]).map((x) => x.toString(16)).join(" ");   // { raw }: a whole message

/** A simulated Pocket whose flash stays between runs; a run is a switching on. */
class Pocket {
  constructor() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "pocket-update-"));
    this.flash = path.join(this.dir, "flash");
    test.after(() => fs.rmSync(this.dir, { recursive: true, force: true }));
  }
  /** `messages`: bodies after F0 7D 50 50, sent `gap` ms apart from 400 ms on, or at `times` (ms). */
  run(messages, { gap = 4, key, times } = {}) {
    const sc = path.join(this.dir, "scenario"), at = (i) => (times ? times[i] : 400 + i * gap);
    fs.writeFileSync(sc, messages.map((m, i) => `${at(i)} midi ${hex(m)}`).join("\n") + "\n");
    const env = [`POCKET_STORE=${lin(path.join(this.dir, "store"))}`, `POCKET_FLASH=${lin(this.flash)}`, ...(key ? [`POCKET_KEY=${key}`] : [])];
    const cmd = ["env", ...env, lin(bin), lin(sc), String(times ? times.at(-1) + 1500 : 1500 + messages.length * gap)];
    const out = execFileSync(win ? "wsl" : cmd[0], win ? ["-d", process.env.WSL_DISTRO || "Ubuntu", "--", ...cmd] : cmd.slice(1),
      { env: { ...process.env, MSYS_NO_PATHCONV: "1" }, maxBuffer: 1 << 26 });
    const lines = out.toString().trim().split("\n").map((l) => JSON.parse(l));
    const answers = [];
    const sysex = lines.filter((l) => l.sysex).flatMap((l) => l.sysex);        // (in USB-MIDI's 3-byte pieces)
    for (let i = 0, e; (e = sysex.indexOf(0xf7, i)) >= 0; i = e + 1) answers.push(sysex.slice(i + 4, e));
    return { answers, restarted: lines.some((l) => l.restart === "update"), rom: lines.some((l) => l.restart === "rom-download"),
      frames: lines.filter((l) => l.pads) };
  }
  info() {
    const [a] = this.run([[0x10]]).answers;
    assert.equal(a[0], 0x50);
    return { protocol: a[1], last: a[2], largest: U.get7(a.slice(3, 6)), version: String.fromCharCode(...a.slice(6)) };
  }
  stored(at, n) {
    return new Uint8Array(fs.readFileSync(this.flash).subarray(at, at + n));
  }
}

const firmware = () => new Uint8Array(fs.readFileSync(fwPath));
const update = (fw) => [U.beginMessage(fw), ...Array.from({ length: Math.ceil(fw.length / U.CHUNK) }, (_, i) => U.pieceMessage(fw, i * U.CHUNK)), U.finishMessage()];

test("before any update: protocol 1, no copy, its version, the room left", { skip }, () => {
  const i = new Pocket().info();
  assert.deepEqual(i, { protocol: 1, last: 0, largest: 0x71000 - 0x30000, version: "1.3.0" });
});

test("a whole update: every piece answered, then the copy and the restart; stored as the bootloader would", { skip }, () => {
  const pad = new Pocket(), fw = firmware(), r = pad.run(update(fw));
  const pieces = Math.ceil(fw.length / U.CHUNK);
  assert.deepEqual(r.answers[0], [0x51, 1], "begun");
  for (let i = 0; i < pieces; i++) assert.deepEqual(r.answers[1 + i], [0x52, ...U.put7(i * U.CHUNK, 3), 1], `piece ${i}`);
  assert.deepEqual(r.answers[1 + pieces], [0x53, 1], "checked");
  assert.equal(r.answers.length, pieces + 2);
  assert.ok(r.restarted, "and it restarts into it");
  assert.ok(r.frames.some((f) => f.pads.filter((c) => c === 0x303030).length >= 8), "the pads fill up as it goes");
  assert.deepEqual(pad.stored(0x9000, fw.length), sfcEncryptAt(fw, 0x9000), "the app area holds it, enciphered");
  assert.ok(pad.stored(0x9000 + fw.length, 0x1000 - (fw.length & 0xfff)).every((x) => x === 0xff), "and nothing after it");
  const after = pad.info();
  assert.equal(after.last, 1, "the next start says the copy went well");
  assert.equal(pad.info().last, 0, "once");
});

test("pieces lost or repeated: a repeat is answered again; a gap is refused; nothing is copied", { skip }, () => {
  const pad = new Pocket(), fw = firmware(), m = update(fw);
  pad.info();                                                           // (its flash is made at the first start)
  const before = pad.stored(0x9000, 0x200);
  const r = pad.run([m[0], m[1], m[1], m[3], m[2], m.at(-1)]);
  assert.deepEqual(r.answers.map((a) => a.at(-1)), [1, 1, 1, 6, 1, 6], "finished with pieces missing: out of order too");
  assert.ok(!r.restarted);
  assert.deepEqual(pad.stored(0x9000, 0x200), before, "the running firmware is untouched");
});

test("a damaged or foreign file, too big, or finish without a start: refused, nothing copied", { skip }, () => {
  const pad = new Pocket(), fw = firmware();
  const bad = Uint8Array.from(fw); bad[0x5000] ^= 1;                    // its checksum in begin is the damaged one's
  assert.deepEqual(pad.run(update(bad)).answers.at(-1), [0x53, 8], "its own CRC16 shows the damage");
  const big = new Uint8Array(0x42000);
  assert.deepEqual(pad.run([U.beginMessage(big)]).answers, [[0x51, 2]]);
  assert.deepEqual(pad.run([[0x13]]).answers, [[0x53, 9]]);
  const lie = U.beginMessage(fw); lie[5] ^= 1;                          // another CRC32
  assert.deepEqual(pad.run([lie, ...update(fw).slice(1)]).answers.at(-1), [0x53, 7]);
  assert.ok(!fs.existsSync(pad.flash + ".crumb"));
  assert.equal(pad.info().last, 0);
});

test("a Pocket with another chip key: its own reading back shows it, nothing copied", { skip }, () => {
  const pad = new Pocket(), r = pad.run(update(firmware()).slice(0, 3), { key: "1234" });
  assert.deepEqual(r.answers, [[0x51, 1], [0x52, 0, 0, 0, 5], [0x52, ...U.put7(U.CHUNK, 3), 9]], "and then it has no update going");
});

test("an FM-1, not a computer, cannot update it", { skip }, () => {
  const pad = new Pocket(), dir = pad.dir;
  const sc = path.join(dir, "scenario");
  fs.writeFileSync(sc, `400 midi ${hex([0x10])}\n`);
  const cmd = ["env", `POCKET_STORE=${lin(path.join(dir, "store"))}`, `POCKET_FLASH=${lin(pad.flash)}`, "POCKET_HOST=1", lin(bin), lin(sc), "800"];
  const out = execFileSync(win ? "wsl" : cmd[0], win ? ["-d", process.env.WSL_DISTRO || "Ubuntu", "--", ...cmd] : cmd.slice(1)).toString();
  assert.ok(!out.includes("\"sysex\":[240,125,80,80,80"), "no answer to 10");
});

test("an update that stops coming in is given up after 30 s: its lights go, a late piece is idle", { skip }, () => {
  const pad = new Pocket(), fw = firmware();
  pad.info();
  const m = update(fw), t = [400, 2600, 2700, 20000, 34000, 65000];
  const r = pad.run([m[0], m[1], m[2], m[3], m[4], m[4]], { times: t });
  assert.deepEqual(r.answers.map((a) => a.at(-1)), [1, 1, 1, 1, 1, 9], "each message keeps it going; 30 s of nothing ends it");
  const progress = r.frames.find((f) => f.t > 3000 && f.t < 20000).pads;
  assert.ok(progress.every((c) => c === 0 || c === 0x303030 || c === 0x101010), "the progress lights while it comes");
  const after = r.frames.filter((f) => f.t > 65600).at(-1).pads;
  assert.ok(after.join() !== progress.join() && after.some((c) => c && c !== 0x303030 && c !== 0x101010), "then the pads' own lights");
  assert.equal(r.restarted, false);
});

test("M-Pad-Flasher's soft key from the computer: into the ROM's download mode; anything like it: not", { skip }, () => {
  const soft = [0xf0, 0x22, 0x24, 0x35, 0x7d, 0xf7];
  assert.equal(new Pocket().run([{ raw: soft }]).rom, true);
  assert.equal(new Pocket().run([{ raw: [0xf0, 0x22, 0x24, 0x35, 0x7c, 0xf7] }]).rom, false);
  assert.equal(new Pocket().run([{ raw: [...soft.slice(0, 5), 0x00, 0xf7] }]).rom, false);
});
