// Putting the factory firmware back, end to end without hardware: the page's messages (web/js/restore.js) to the real
// sketch and restore.h in the simulator, whose flash is a file; then the real installer (fw/restore/restore.c, built for
// this computer) on that file, as the chip would run it after the restart. The factory firmware is made up (web_sim.js).
//   bash tests/build_sim.sh (Linux or WSL), then  node --test tests/restore_midi_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as R from "../web/js/restore.js";
import * as C from "../web/js/core.js";
import { CHUNK, get7, crc32 } from "../web/js/update.js";
import { fakeFactory } from "./web_sim.js";
import { buildAppArea, readDir, sfcEncryptAt } from "../web/vendor/pocketinstall.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const bin = path.join(root, "build", "sim-PocketHost"), runner = path.join(root, "build", "restore-run");
const fwPath = path.join(root, "build", "PocketHost.bin"), restorePath = path.join(root, "build", "base", "restore.bin");
const skip = ![bin, runner, fwPath, restorePath].every((p) => fs.existsSync(p)) ? "run tools/build_base.sh, tools/build.sh, tests/build_sim.sh" : false;
const win = process.platform === "win32";
const lin = (p) => (win ? p.replace(/^(\w):/, (_, d) => `/mnt/${d.toLowerCase()}`).replaceAll("\\", "/") : p);
const HEAD = [0xf0, 0x7d, 0x50, 0x50];
const hex = (m) => [...HEAD, ...m, 0xf7].map((x) => x.toString(16)).join(" ");
const exec = (cmd) => execFileSync(win ? "wsl" : cmd[0], win ? ["-d", process.env.WSL_DISTRO || "Ubuntu", "--", ...cmd] : cmd.slice(1),
  { env: { ...process.env, MSYS_NO_PATHCONV: "1" }, maxBuffer: 1 << 26 }).toString();

const view = fakeFactory(), factoryRaw = C.viewToRaw(view, 0x26000);
const OPEN_VM = [0x71000, 0x4000];

/** A Pocket with Pocket Pad FM-1 installed over that factory flash: the bootloader at 0x1000, the firmware at 0x9000. */
class Pocket {
  constructor() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "pocket-restore-"));
    this.flash = path.join(this.dir, "flash");
    test.after(() => fs.rmSync(this.dir, { recursive: true, force: true }));
    const f = new Uint8Array(0x80000).fill(0xff);
    f.set(factoryRaw.subarray(0, 0x1000), 0);                                    // sector 0: points at 0x1000
    f.set(factoryRaw.subarray(0x75000), 0x75000);                                // the pad's own data
    const dir = readDir(view.subarray(0x1000, 0x1120));
    this.boot = buildAppArea(new Uint8Array(11424).map((_, i) => (i * 5) & 0xff), new Uint8Array(864), dir, 0x1e00120, OPEN_VM, OPEN_VM[0]);
    f.set(sfcEncryptAt(this.boot, 0x1000), 0x1000);
    const app = new Uint8Array(fs.readFileSync(fwPath));
    f.set(sfcEncryptAt(app, 0x9000), 0x9000);
    f.fill(0x17, 0x71000, 0x71100);                                              // its settings
    fs.writeFileSync(this.flash, f);
    this.before = f;
  }
  run(messages, gap = 4) {
    const sc = path.join(this.dir, "scenario");
    fs.writeFileSync(sc, messages.map((m, i) => `${400 + i * gap} midi ${hex(m)}`).join("\n") + "\n");
    const env = [`POCKET_STORE=${lin(path.join(this.dir, "store"))}`, `POCKET_FLASH=${lin(this.flash)}`];
    const lines = exec(["env", ...env, lin(bin), lin(sc), String(1500 + messages.length * gap)]).trim().split("\n").map((l) => JSON.parse(l));
    const answers = [], sysex = lines.filter((l) => l.sysex).flatMap((l) => l.sysex);
    for (let i = 0, e; (e = sysex.indexOf(0xf7, i)) >= 0; i = e + 1) answers.push(sysex.slice(i + 4, e));
    return { answers, restart: lines.find((l) => l.restart)?.restart };
  }
  installer() { return JSON.parse(exec([lin(runner), lin(this.flash)]).trim()).installer; }
  stored(at, n) { return new Uint8Array(fs.readFileSync(this.flash).subarray(at, at + n)); }
}

const parts = (inst) => {
  const image = view.slice(0x1000, 0x26000), m = [];
  for (const [part, b] of [[R.PART.image, image], [R.PART.installer, inst]]) {
    m.push(R.beginMessage(part, b));
    for (let o = 0; o < b.length; o += CHUNK) m.push(R.pieceMessage(part, b, o));
  }
  return m;
};
const installerArea = () => R.installerArea(view, new Uint8Array(fs.readFileSync(restorePath)));

test("14: room, the chip key, and the CRC32 of each sector of the pad's own data", { skip }, () => {
  const pad = new Pocket(), [a] = pad.run([R.aboutMessage()]).answers;
  assert.equal(a[0], 0x54);
  assert.equal(a[1], 1, "room");
  assert.equal(get7(a.slice(2, 5)), 0x980f);
  const crcs = Array.from({ length: 11 }, (_, i) => get7(a.slice(5 + 5 * i, 10 + 5 * i)) >>> 0);
  assert.deepEqual(R.dataDiffers(factoryRaw, crcs), [], "the same as the backup's");
});

test("a whole restore: every piece taken, the handover, then the installer: the factory flash, byte for byte", { skip }, () => {
  const pad = new Pocket(), inst = installerArea(), m = [...parts(inst), R.goMessage()];
  const r = pad.run(m);
  const pieces = m.length - 3;
  assert.equal(r.answers.length, m.length);
  assert.deepEqual(r.answers[0], [0x55, 1, 1], "image begun");
  assert.ok(r.answers.slice(1, 1 + 0x25000 / CHUNK).every((a, i) => a.join() === [0x56, 1, ...a.slice(2, 5), 1].join() && get7(a.slice(2, 5)) === i * CHUNK));
  assert.deepEqual(r.answers[1 + 0x25000 / CHUNK], [0x55, 2, 1], "installer begun");
  assert.ok(r.answers.slice(2 + 0x25000 / CHUNK, -1).every((a) => a[0] === 0x56 && a[1] === 2 && a.at(-1) === 1));
  assert.deepEqual(r.answers.at(-1), [0x57, 1], "handed over");
  assert.equal(r.restart, "restore");
  assert.ok(pieces > 0);

  const sector = new Uint8Array(0x1000).fill(0xff);
  sector.set(sfcEncryptAt(inst, 0x1000));
  for (let i = inst.length; i < 0x1000; i++) sector[i] = 0xff;
  assert.deepEqual(pad.stored(0x1000, 0x1000), sector, "the installer at 0x1000, as the chip's loader reads it");
  assert.deepEqual(pad.stored(0x2000, 0x7000), pad.before.subarray(0x2000, 0x9000), "the rest of the bootloader still there");
  assert.deepEqual(pad.stored(0x68000, 0x8000), pad.before.subarray(0x1000, 0x9000), "and all of its slot copied aside");
  assert.equal(new DataView(pad.stored(0x70000, 4).buffer).getUint32(0, true), 0x52465050, "the header");

  assert.equal(pad.installer(), "restart");
  const after = pad.stored(0, 0x80000);
  assert.deepEqual(after.subarray(0, 0x75000), factoryRaw.subarray(0, 0x75000), "0..0x75000: the factory flash, byte for byte");
  assert.deepEqual(after.subarray(0x75000), pad.before.subarray(0x75000), "the pad's own data untouched");
  assert.equal(crc32(after.subarray(0x26000, 0x75000).filter((b) => b !== 0xff)), 0, "the factory firmware's VM empty");
});

test("refused before the handover: a damaged image, the base's installer; nothing outside the staging changes", { skip }, () => {
  const pad = new Pocket(), inst = installerArea();
  const bad = parts(inst);
  const image = view.slice(0x1000, 0x26000); image[0x4000] ^= 1;               // its CRC32 announced as the damaged one's
  bad.splice(0, 1 + 0x25000 / CHUNK, R.beginMessage(1, image), ...Array.from({ length: 0x25000 / CHUNK }, (_, i) => R.pieceMessage(1, image, i * CHUNK)));
  let r = pad.run([...bad, R.goMessage()]);
  assert.deepEqual(r.answers.at(-1), [0x57, 8], "its own checksums show the damage");
  assert.equal(r.restart, undefined);
  const untagged = R.installerArea(view, new Uint8Array(fs.readFileSync(restorePath)));
  untagged.fill(0, 0x120, 0x200);                                               // (no tag, and not an area any more)
  r = pad.run([...parts(untagged), R.goMessage()]);
  assert.notDeepEqual(r.answers.at(-1), [0x57, 1]);
  assert.deepEqual(pad.stored(0, 0x41000), pad.before.subarray(0, 0x41000), "nothing below the staging written");
  assert.deepEqual(pad.stored(0x71000, 0xf000), pad.before.subarray(0x71000), "nor the settings or the pad's data");
  assert.deepEqual(pad.run([R.goMessage()]).answers, [[0x57, 9]], "go with nothing sent");
});
