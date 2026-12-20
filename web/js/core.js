// SPDX-License-Identifier: MIT
// The Pocket flash page without the page: the factory firmware's service port, the backup and its checks, and the
// install of the open bootloader. No DOM, so tests/web_test.mjs runs it under Node. It is the browser's version of
// tools/backup_stock.py and tools/pocket.py; the checksums, ciphers and image builders are 12-Step Program's
// pocketinstall.js (MIT, web/vendor/).
import {
  Sinco, InstallError, appDirHead, buildAppArea, crc16, crc32, installerArea, readDir, sector0Keystream,
  sector0WithAppDir, sfcEncryptAt, stageBlob, INSTALL_DIR, STAGE, STAGE_END, DEST,
} from "../vendor/pocketinstall.js";

export { InstallError, INSTALL_DIR, STAGE, STAGE_END, DEST };

export const FLASH_SIZE = 0x80000;
const SECTOR = 0x1000;
const APP_DIR = 0x9000;                                 // where the open bootloader keeps the firmware
const BOOT_VMA = 0x1e00120, APP_VMA = 0x1e08120;        // entry points: an area at 0x1000, one at 0x9000
const OPEN_VM = [0x71000, 0x4000];

export const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const xor = (a, b) => a.map((x, i) => x ^ b[i]);

export async function sha256(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------------------------ finding the pad

/** A port's name without Windows' "MIDIIN2 (…)" / "MIDIOUT2 (…)" difference, to pair an input with its output. */
export const portKey = (name) => (name || "").replace(/MIDI(IN|OUT)/, "");
/** Pocket Pad FM-1's MIDI port. Windows names it after the MIDI interface ("SMC-PAD Pocket MIDI"); macOS, Linux and
 * ChromeOS usually after the product ("M-Vave SMC-PAD Pocket open fw", "… MIDI 1" on Linux): both must match. */
export const OPEN_NAME = /smc-pad pocket (midi|open fw)|12-step program|pocket drums/i;
/** The factory firmwares this page installs over: the same Sinco board, sold as the M-VAVE SMC-PAD Pocket and the Donner
 * Starrypad Mini (the same bootloader, chip key, board config and calibration place; checked on both). Their MIDI ports,
 * and what they answer to the version query. */
export const FACTORY_PORT = /sinco|smc-pad|starrypad/i;
export const FACTORY_NAME = /^(SMC-PAD Pocket|STARRYPAD MINI)/i;

/** The factory firmware's service port: the one that answers the version query. { link, name } or null. */
export async function findFactory(access) {
  const outs = [...access.outputs.values()];
  const ins = [...access.inputs.values()]
    .filter((p) => FACTORY_PORT.test(p.name || "") && !OPEN_NAME.test(p.name))
    .sort((a, b) => /private/i.test(b.name) - /private/i.test(a.name));
  for (const input of ins) {
    const output = outs.find((o) => portKey(o.name) === portKey(input.name));
    if (!output) continue;
    const link = new Sinco(input, output);
    const name = await link.query().catch(() => null);
    if (name && FACTORY_NAME.test(name)) return { link, name };
    link.close();
  }
  return null;
}

/** Is a pad with the open bootloader running its firmware here (as opposed to waiting in the bootloader)? */
export const openPort = (access) => [...access.inputs.values()].some((p) => OPEN_NAME.test(p.name || ""));

// ------------------------------------------------------------------------------ the backup

/** What the factory firmware reads out <-> what the chip holds. The same XOR both ways. */
export function viewToRaw(view, vm) {
  const raw = Uint8Array.from(view);
  raw.set(xor(view.subarray(0, SECTOR), sector0Keystream()), 0);
  raw.set(sfcEncryptAt(view.subarray(DEST, vm), DEST), DEST);
  return raw;
}

/** The whole flash through the factory firmware, read twice. Reading cannot change anything. */
export async function readFactory(link, progress = () => {}) {
  const pass = async (n) => {
    const out = new Uint8Array(FLASH_SIZE);
    for (let a = 0; a < FLASH_SIZE; a += SECTOR) {
      out.set(await link.read(a, SECTOR), a);
      progress((100 * (n * FLASH_SIZE + a + SECTOR)) / (2 * FLASH_SIZE));
    }
    return out;
  };
  const one = await pass(0), two = await pass(1);
  if (!same(one, two)) throw new InstallError("backup", "The two readings of the flash differ, so this is not a good backup. Try again.");
  return one;
}

function checkArea(area, entryVma) {
  const d = readDir(area);
  const head = d[0];
  const ok = head.offset === entryVma && head.size > 0x120 && head.size <= area.length && crc16(area.subarray(2, 32)) === head.hdrCrc &&
    crc16(area.subarray(0x20, head.size)) === head.dataCrc;
  return { ok, dir: d, size: head.size };
}

/** Check a factory backup against the checksums in the pad's own directories. Throws when it is not whole. */
export function checkFactory(view) {
  const bad = (why) => new InstallError("backup", `The backup does not pass its checks (${why}). Nothing was written to the Pocket.`);
  if (view.length !== FLASH_SIZE) throw bad("wrong size");
  const area = checkArea(view.subarray(DEST), BOOT_VMA);
  if (!area.ok) throw bad("the firmware's checksum is wrong");
  const vmE = area.dir.find((e) => e.name === "VM");
  const vm = vmE ? DEST + vmE.offset : 0;
  if (!vmE || vm % SECTOR || vm <= DEST + area.size - 1 || vm > INSTALL_DIR) throw bad("no data area where the factory firmware has it");
  const sector0 = viewToRaw(view, vm).subarray(0, SECTOR);
  if (appDirHead(sector0).target !== DEST) throw bad("the Pocket does not start the factory firmware");
  return { vm, size: area.size };
}

/** Check a raw dump of a Pocket with the open bootloader. */
export function checkOpen(raw) {
  if (raw.length !== FLASH_SIZE) throw new InstallError("backup", "The backup has the wrong size. Try again.");
  const boot = checkArea(sfcEncryptAt(raw.subarray(DEST, APP_DIR), DEST), BOOT_VMA);
  const app = checkArea(sfcEncryptAt(raw.subarray(APP_DIR, OPEN_VM[0]), APP_DIR), APP_VMA);
  if (!boot.ok || appDirHead(raw.subarray(0, SECTOR)).target !== DEST)
    throw new InstallError("backup", "The backup does not pass its checks (the bootloader's checksum is wrong). Try again.");
  return { app: app.ok };
}

/** An uncompressed ZIP of { name: Uint8Array }. */
export function zip(files, when = new Date()) {
  const enc = new TextEncoder();
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [], central = [];
  let off = 0;
  for (const [name, data] of Object.entries(files)) {
    const n = enc.encode(name);
    const common = new DataView(new ArrayBuffer(26));
    [[0, 20], [2, 0], [4, 0], [6, time], [8, date], [22, n.length], [24, 0]].forEach(([o, v]) => common.setUint16(o, v, true));
    [[10, crc32(data)], [14, data.length], [18, data.length]].forEach(([o, v]) => common.setUint32(o, v, true));
    const c = new Uint8Array(common.buffer);
    const c1 = new DataView(new ArrayBuffer(6)), c2 = new DataView(new ArrayBuffer(14));
    c1.setUint32(0, 0x02014b50, true);
    c1.setUint16(4, 20, true);
    c2.setUint32(10, off, true);
    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), c, n, data);
    central.push(new Uint8Array(c1.buffer), c, new Uint8Array(c2.buffer), n);
    off += 4 + 26 + n.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.length, 0), count = Object.keys(files).length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, size, true);
  end.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  all.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
}

const FACTORY_README = `The factory flash of one SMC-PAD Pocket (M-VAVE) or Starrypad Mini (Donner).

raw.bin   the 512 KB as they are in the flash chip: the form needed to write the firmware back
view.bin  the same flash as the firmware reads it (its program is plain here)
info.json version, date and SHA-256 checksums

It holds the maker's firmware and this pad's own calibration and Bluetooth data. Keep it, in more than one place: the
factory firmware cannot be downloaded anywhere. Do not publish it: the firmware is the maker's.
Pocket Pad FM-1 1.2.0 and later write the factory firmware back from it, on this pad or another of the same model (each
pad keeps its own calibration): the install page, "Back to the factory firmware".
`;

/** The backup file's bytes. `what`: { version, raw, view? }. */
export async function packBackup({ version, raw, view }, when = new Date()) {
  const files = { "raw.bin": raw };
  if (view) files["view.bin"] = view;
  const info = { firmware: version, factory: !!view, taken: when.toISOString(), flash_size: FLASH_SIZE, sha256: {} };
  for (const [n, d] of Object.entries(files)) info.sha256[n] = await sha256(d);
  const text = (s) => new TextEncoder().encode(s);
  files["info.json"] = text(JSON.stringify(info, null, 1) + "\n");
  if (view) files["README.txt"] = text(FACTORY_README);
  return zip(files, when);
}

export function backupName(version, when = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${version.replace(/\W+/g, "_").replace(/^_+|_+$/g, "")}_${when.getFullYear()}${p(when.getMonth() + 1)}${p(when.getDate())}_` +
    `${p(when.getHours())}${p(when.getMinutes())}.zip`;
}

// ------------------------------------------------------------------------------ the install

/**
 * The bootloader over the factory firmware, up to the power cycle. `view` is the backup just made of this pad and
 * `files` = { boot, install, cfg? } (the two programs; the pad's own cfg_tool.bin is used). Until sector 0 changes, only
 * free flash is written and the factory firmware stays in place. Not the vendor module's prepare(): that one gives up
 * without putting sector 0 back when the write itself gets no answer.
 */
export async function installBootloader(link, view, files, step = () => {}) {
  const { vm } = checkFactory(view);
  const dir = readDir(view.subarray(DEST, DEST + 0x120));
  const vmE = dir.find((e) => e.name === "VM");
  const cfg = view.slice(DEST + dir[2].offset, DEST + dir[2].offset + dir[2].size);
  const bootArea = buildAppArea(files.boot, cfg, dir, BOOT_VMA, OPEN_VM, OPEN_VM[0]);
  if (DEST + bootArea.length > APP_DIR) throw new InstallError("pkg", "The bootloader is too big for its place.");
  // stored encrypted: the uboot fetches the installer through the cipher, and the factory firmware writes raw bytes
  const inst = sfcEncryptAt(installerArea(files.install, dir, cfg, [vmE.offset, vmE.size]), INSTALL_DIR);
  const stage = stageBlob(bootArea, vm);

  step("check");
  const name = await link.query();
  if (!name || !FACTORY_NAME.test(name))
    throw new InstallError("model", `This is for the M-VAVE SMC-PAD Pocket and the Donner Starrypad Mini; this pad says ${name || "nothing"}.`);
  for (const [a, n] of [[0, 0x2000], [0x7e000, SECTOR]])
    if (!same(await link.read(a, n), view.subarray(a, a + n)))
      throw new InstallError("other", "The Pocket is not as it was when the backup was made. Back it up again.");
  if (view.subarray(INSTALL_DIR, STAGE_END).some((b) => b !== 0xff))
    throw new InstallError("layout", "The flash the installer needs is in use: not a Pocket this page knows.");

  const total = inst.length + stage.length;
  await link.write(INSTALL_DIR, inst, (n) => step("write", (100 * n) / total));
  await link.write(STAGE, stage, (n) => step("write", (100 * (inst.length + n)) / total));
  step("verify");
  if (!same(await link.read(INSTALL_DIR, inst.length), inst) || !same(await link.read(STAGE, stage.length), stage))
    throw new InstallError("verify", "What was written did not read back. The factory firmware is untouched; try again.");

  step("sector0");
  const K = sector0Keystream();
  const now = async () => xor(await link.read(0, SECTOR), K);
  const old = xor(view.subarray(0, SECTOR), K);
  const next = sector0WithAppDir(old, INSTALL_DIR);
  const put = async (data) => {
    try {
      await link.write(0, data);
    } catch { /* the reading back decides */ }
    try { return same(await now(), data); } catch { return false; }
  };
  if (await put(next)) return;
  for (let i = 0; i < 5; i++)
    if (await put(old)) throw new InstallError("verify", "The last step did not read back, and was undone: the Pocket is as it was. Try again.");
  throw new InstallError("sector0", "The start sector could not be put back. Leave the Pocket switched on and plugged in, and keep this page open.");
}
