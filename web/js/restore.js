// SPDX-License-Identifier: MIT
// Putting the factory firmware back, the page's side of sketches/PocketHost/restore.h: from a backup the flash page
// saved of a pad of the same model (a ZIP with raw.bin, view.bin, info.json), over the same link as an update (presets.js). The pad
// stores the factory firmware and the restore installer (fw/restore/), checks them, and hands over; the installer puts
// the factory firmware back, after which the factory firmware's own read command shows what is there. No DOM.
import { buildAppArea, readDir } from "../vendor/pocketinstall.js";
import * as C from "./core.js";
import { CHUNK, pack7, put7, get7, crc32 } from "./update.js";
import { PresetError } from "./presets.js";

export const DEST = 0x1000, IMAGE_LEN = 0x25000, VM = 0x26000, ERASE_END = 0x75000, INST_MAX = 0x2000;
export const DATA = ERASE_END, DATA_SECTORS = 11;            // the pad's own data, which nothing here writes
export const SETTINGS = 0x25000;     // the factory firmware's VM (its settings) starts here; it rewrites them as it starts
const SECTOR = 0x1000, BOOT_VMA = 0x1e00120, OPEN_VM = [0x71000, 0x4000];
const TAG = new TextEncoder().encode("PPFR installer 1");    // restore_format.h RESTORE_TAG
export const PART = { image: 1, installer: 2 };

/** What the pad's answers mean (restore.h Result); 1 is done. */
export const RESULTS = {
  0: "The Pocket refused it.",
  2: "A part has the wrong size.",
  3: "The Pocket could not erase its flash for it.",
  4: "The Pocket could not write a piece to its flash.",
  5: "A piece did not read back from the Pocket's flash as it was sent.",
  6: "A piece arrived out of order.",
  7: "A part did not arrive whole: its checksum is wrong.",
  8: "The backup's firmware does not pass its own checks.",
  9: "The Pocket had nothing going.",
  10: "The firmware on this Pocket is too big to leave room for this.",
  11: "The backup's firmware is not laid out as the factory firmware is.",
  12: "The installer is not the one this firmware knows: reload the page.",
  13: "The Pocket could not keep a copy of its bootloader. Nothing was changed.",
  14: "The handover did not read back, and was undone: the Pocket is as it was.",
  15: "The handover did not read back, nor did undoing it. Leave the Pocket switched on and plugged in, and try again.",
  16: "This backup is of the other model: its factory firmware keeps the pad's data (Bluetooth, calibration) elsewhere than this Pocket has it. Choose a backup of this model.",
};

export class RestoreError extends Error {
  constructor(code, message) {
    super(message || RESULTS[code] || `The Pocket answered ${code}.`);
    this.code = code;
  }
}

// ------------------------------------------------------------------------------ the backup

/** { name: bytes } of a ZIP: stored entries (as the flash page writes them) or deflated (as a ZIP tool may). */
export async function unzip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = {};
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 0x10016); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new RestoreError("zip", "This is not a ZIP file.");
  let p = dv.getUint32(end + 16, true);
  for (let n = dv.getUint16(end + 10, true); n > 0; n--) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new RestoreError("zipBad", "The ZIP file is damaged.");
    const method = dv.getUint16(p + 10, true), packed = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extra = dv.getUint16(p + 30, true), comment = dv.getUint16(p + 32, true), local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen)).replace(/^.*\//, "");
    const at = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const data = bytes.subarray(at, at + packed);
    if (method === 0) out[name] = data.slice(0, size);
    else if (method === 8) out[name] = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    else throw new RestoreError("zipPacked", "The ZIP file is packed in a way this page cannot read.");
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

/**
 * A backup the flash page saved of a factory pad, checked: its checksums, the factory firmware's own, raw.bin and
 * view.bin the same flash, and the layout this restore knows (nothing between the factory firmware's VM and the pad's
 * data). { raw, view, version, image }: image is what goes to 0x1000, plain.
 */
export async function openBackup(zipBytes) {
  const bad = (code, why) => new RestoreError(code, why);
  const files = await unzip(zipBytes);
  if (!files["raw.bin"] || !files["view.bin"] || !files["info.json"]) {
    if (files["raw.bin"] && files["info.json"]) throw bad("afterInstall", "This backup was made after the first install: it has no factory firmware in it.");
    throw bad("notBackup", "This is not a backup of a pad's factory firmware: it has no view.bin, raw.bin and info.json. Choose the backup the flash page saved before the first install.");
  }
  let info;
  try { info = JSON.parse(new TextDecoder().decode(files["info.json"])); } catch { throw bad("info", "Its info.json cannot be read."); }
  if (!info.factory) throw bad("afterInstall", "This backup was made after the first install: it has no factory firmware in it.");
  for (const n of ["raw.bin", "view.bin"])
    if (info.sha256?.[n] !== (await C.sha256(files[n]))) throw bad("damaged", `Its ${n} does not match the checksum it was saved with: the file is damaged.`);
  const raw = files["raw.bin"], view = files["view.bin"];
  let vm;
  try { ({ vm } = C.checkFactory(view)); } catch { throw bad("checks", "Its factory firmware does not pass its own checks."); }
  if (vm !== VM) throw bad("layout", "Its factory firmware is not laid out as the ones this page knows.");
  if (!C.same(C.viewToRaw(view, vm).subarray(0, VM), raw.subarray(0, VM))) throw bad("mixed", "Its raw.bin and view.bin are not the same flash.");
  if (view.subarray(VM, ERASE_END).some((b) => b !== 0xff)) throw bad("layout", "Its flash is used where the factory firmware's is empty: not a pad this page knows.");
  return { raw, view, version: info.firmware || "", image: view.slice(DEST, DEST + IMAGE_LEN) };
}

/** The restore installer as an app area for 0x1000, with the backup's directory and cfg_tool.bin, as the install made
 * the bootloader's (core.js installBootloader). */
export function installerArea(view, restoreBin) {
  if (!tagged(restoreBin)) throw new RestoreError(12);
  const dir = readDir(view.subarray(DEST, DEST + 0x120));
  const cfg = view.slice(DEST + dir[2].offset, DEST + dir[2].offset + dir[2].size);
  const area = buildAppArea(restoreBin, cfg, dir, BOOT_VMA, OPEN_VM, OPEN_VM[0]);
  if (area.length > INST_MAX) throw new RestoreError("pkg", "The restore installer is too big for its place.");
  return area;
}

/** The sectors of the pad's own data whose CRC32 differs from the backup's: [address, ...]. For information only: the
 * restore never writes them, so a backup of another pad of the same model does as well as this pad's own. */
export function dataDiffers(raw, crcs) {
  return crcs.map((c, i) => [DATA + i * SECTOR, c]).filter(([a, c]) => crc32(raw.subarray(a, a + SECTOR)) !== c).map(([a]) => a);
}

// ------------------------------------------------------------------------------ the messages

export const aboutMessage = () => [0x14];
export const beginMessage = (part, b) => [0x15, part, ...put7(b.length, 3), ...put7(crc32(b), 5)];
export const pieceMessage = (part, b, offset) => [0x16, part, ...put7(offset, 3), ...pack7(b.subarray(offset, offset + CHUNK))];
export const goMessage = () => [0x17];

/** { room, key, crcs } from Pocket Pad FM-1 1.2.0 or later; null from one that cannot do this (it does not answer). */
export async function about(link, ms = 1500) {
  let r;
  try {
    r = await link.ask(0x14, [], ms);
  } catch (e) {
    if (e instanceof PresetError && e.message === "silent") return null;
    throw e;
  }
  const crcs = [];
  for (let i = 0; i < DATA_SECTORS; i++) crcs.push(get7(r.slice(4 + 5 * i, 9 + 5 * i)) >>> 0);
  return { room: r[0] === 1, key: get7(r.slice(1, 4)), crcs };
}

async function send(link, part, b, progress) {
  const [, ...beginArgs] = beginMessage(part, b);
  let r = await link.ask(0x15, beginArgs, 20000);         // (it erases first)
  if (r[0] !== part || r[1] !== 1) throw new RestoreError(r[1]);
  for (let offset = 0; offset < b.length; offset += CHUNK) {
    const [, ...args] = pieceMessage(part, b, offset);
    for (let tries = 1; ; tries++) {
      try {
        r = await link.ask(0x16, args, 3000);
        break;
      } catch (e) {                                       // an answer lost: the pad takes the same piece again
        if (!(e instanceof PresetError) || e.message !== "silent" || tries === 3) throw e;
      }
    }
    if (r[0] !== part || get7(r.slice(1, 4)) !== offset) throw new RestoreError(6);
    if (r[4] !== 1) throw new RestoreError(r[4]);
    progress(Math.min(1, (offset + CHUNK) / b.length));
  }
}

/**
 * Checks the pad against the backup, sends both parts and hands over. `progress(fraction)` as the pieces go. Resolves
 * when the pad has handed over to the installer: it restarts by itself, and the factory firmware is back in about 15 s.
 */
export async function restore(link, backup, restoreBin, progress = () => {}) {
  const a = await about(link);
  if (!a) throw new RestoreError("old", "This Pocket's firmware cannot put the factory firmware back: install the latest Pocket Pad FM-1 first.");
  if (!a.room) throw new RestoreError(10);
  const inst = installerArea(backup.view, restoreBin);
  const total = backup.image.length + inst.length;
  await send(link, PART.image, backup.image, (f) => progress((f * backup.image.length) / total));
  await send(link, PART.installer, inst, (f) => progress((backup.image.length + f * inst.length) / total));
  const r = await link.ask(0x17, [], 30000);
  if (r[0] !== 1) throw new RestoreError(r[0]);
}

/**
 * The factory firmware, once it is back: sector 0, the firmware and its directory (0..SETTINGS) read through its own
 * read command and compared with the backup. The addresses of the sectors that differ ([] when it is the backup, byte
 * for byte). Not its VM from SETTINGS on: the factory firmware updates its settings there as it starts.
 */
export async function verify(link, view, progress = () => {}) {
  const differ = [];
  for (let a = 0; a < SETTINGS; a += SECTOR) {
    if (!C.same(await link.read(a, SECTOR), view.subarray(a, a + SECTOR))) differ.push(a);
    progress((a + SECTOR) / SETTINGS);
  }
  return differ;
}

/** Does this app area carry the installer's tag? (The firmware checks it again.) */
export function tagged(area) {
  outer: for (let i = 0; i + TAG.length <= area.length; i++) {
    for (let j = 0; j < TAG.length; j++) if (area[i + j] !== TAG[j]) continue outer;
    return true;
  }
  return false;
}
