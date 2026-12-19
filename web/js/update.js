// SPDX-License-Identifier: MIT
// SMC-PAD Pocket FM updating itself over MIDI: the page's side of sketches/PocketHost/update.h. Over a PresetLink
// (presets.js); the pad checks everything again, and copies the new firmware over itself only when all of it is in.
import { PresetError } from "./presets.js";

export const CHUNK = 512;               // plain bytes in one piece (update.h CHUNK)
export const PROTOCOL = 1;

/** What the pad's answers mean (update.h Result); 1 is done. */
export const RESULTS = {
  0: "The Pocket refused it.",
  2: "This firmware is too big for the room the Pocket has for it.",
  3: "The Pocket could not erase its flash for it.",
  4: "The Pocket could not write a piece to its flash.",
  5: "A piece did not read back from the Pocket's flash as it was sent.",
  6: "A piece arrived out of order.",
  7: "The firmware did not arrive whole: its checksum is wrong.",
  8: "This file is not an SMC-PAD Pocket FM firmware the Pocket can start.",
  9: "The Pocket had no update going.",
};

export class UpdateError extends Error {
  constructor(code, message) {
    super(message || RESULTS[code] || `The Pocket answered ${code}.`);
    this.code = code;
  }
}

/** 7 bytes as 8: the first holds their top bits (bit i: byte i). */
export function pack7(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i += 7) {
    const top = out.push(0) - 1;
    for (let j = 0; j < 7 && i + j < bytes.length; j++) {
      out[top] |= (bytes[i + j] >> 7) << j;
      out.push(bytes[i + j] & 0x7f);
    }
  }
  return out;
}
export const put7 = (v, n) => Array.from({ length: n }, (_, i) => Math.floor(v / 2 ** (7 * i)) & 0x7f);
export const get7 = (b) => b.reduceRight((v, x) => v * 128 + x, 0);

let table;
export function crc32(bytes) {
  table ??= Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  let c = 0xffffffff;
  for (const b of bytes) c = table[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The messages, as update.h reads them (without F0 7D 50 50 and F7). */
export const beginMessage = (fw) => [0x11, ...put7(fw.length, 3), ...put7(crc32(fw), 5)];
export const pieceMessage = (fw, offset) => [0x12, ...put7(offset, 3), ...pack7(fw.subarray(offset, offset + CHUNK))];
export const finishMessage = () => [0x13];

/** { protocol, last: 0 none | 1 done | 2 problems, largest, version } of the firmware the pad runs; null when it has no
 * updater (SMC-PAD Pocket FM before 1.0 does not answer). */
export async function info(link, ms = 1000) {
  let r;
  try {
    r = await link.ask(0x10, [], ms);
  } catch (e) {
    if (e instanceof PresetError && e.message === "silent") return null;
    throw e;
  }
  return { protocol: r[0], last: r[1], largest: get7(r.slice(2, 5)), version: String.fromCharCode(...r.slice(5)) };
}

/**
 * Sends `fw` (an app area, as the bootloader takes it) and has the pad apply it. `progress(fraction)` as the pieces go.
 * Resolves when the pad has checked it all and starts copying it; it then restarts by itself, back in a few seconds.
 */
export async function install(link, fw, progress = () => {}) {
  const about = await info(link);
  if (!about) throw new UpdateError("old", "This Pocket's firmware cannot be updated over MIDI.");
  if (about.protocol !== PROTOCOL) throw new UpdateError("protocol", "This Pocket's updater is of another version.");
  if (fw.length > about.largest) throw new UpdateError(2);
  const [, ...beginArgs] = beginMessage(fw);
  let r = await link.ask(0x11, beginArgs, 20000);         // (it erases first)
  if (r[0] !== 1) throw new UpdateError(r[0]);
  progress(0);
  for (let offset = 0; offset < fw.length; offset += CHUNK) {
    const [, ...args] = pieceMessage(fw, offset);
    for (let tries = 1; ; tries++) {
      try {
        r = await link.ask(0x12, args, 3000);
        break;
      } catch (e) {                                       // an answer lost: the pad takes the same piece again
        if (!(e instanceof PresetError) || e.message !== "silent" || tries === 3) throw e;
      }
    }
    if (get7(r.slice(0, 3)) !== offset) throw new UpdateError(6);
    if (r[3] !== 1) throw new UpdateError(r[3]);
    progress(Math.min(1, (offset + CHUNK) / fw.length));
  }
  r = await link.ask(0x13, [], 20000);
  if (r[0] !== 1) throw new UpdateError(r[0]);
}
