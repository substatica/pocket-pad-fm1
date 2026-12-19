// SPDX-License-Identifier: MIT
// SMC-PAD Pocket FM's presets over Web MIDI, without the page. The SysEx is described in sketches/PocketHost/PocketHost.ino.
import { OPEN_NAME, portKey } from "./core.js";

export const PRESETS = 4, PADS = 16;
export const AFTERTOUCH = ["Off", "Per pad (polyphonic)", "Channel"];
export const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
export const noteName = (n) => NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 1);       // 60 = C4
export const SCALES = {
  Chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], Major: [0, 2, 4, 5, 7, 9, 11], Minor: [0, 2, 3, 5, 7, 8, 10],
  "Harmonic minor": [0, 2, 3, 5, 7, 8, 11], Dorian: [0, 2, 3, 5, 7, 9, 10], Mixolydian: [0, 2, 4, 5, 7, 9, 10],
  "Major pentatonic": [0, 2, 4, 7, 9], "Minor pentatonic": [0, 3, 5, 7, 10], Blues: [0, 3, 5, 6, 7, 10],
};

/**
 * Four preset colours each, as a screen shows them. All but Classic follow a version of the FM-1 (M-VAVE's names), in FM1: its
 * body, its keys. The first colours are the device's own, made as strong as LEDs need; black and grey, which LEDs cannot show,
 * give way to its white lettering and the blue of its screen. Related colours fill up the rest.
 */
export const PALETTES = {
  Black: ["#ffffff", "#50c0ff", "#0040ff", "#00ffb0"], Purple: ["#ff40d0", "#7000ff", "#ff0060", "#b8a0ff"],
  Orange: ["#ff6000", "#ff0000", "#ffb800", "#ffe0c0"], "Black-Green": ["#10ffb0", "#ffffff", "#00ff20", "#0090ff"],
  "Cool Gray": ["#ffd0a0", "#5088ff", "#c8f0ff", "#ff8030"], "White-Blue": ["#fff0e0", "#0048ff", "#00c8ff", "#9070ff"],
  Classic: ["#ff0000", "#ffb500", "#00ff00", "#0050ff"],
};
export const FM1 = {
  Black: ["#3c3d3c", "#1c1d1e"], Purple: ["#d18cc8", "#8f62ac"], Orange: ["#c65e3c", "#93453a"],
  "Black-Green": ["#2d3036", "#6ecbbe"], "Cool Gray": ["#dcd4cc", "#3a4144"], "White-Blue": ["#eeeae4", "#4f6d89"],
};
/** In the firmware's order (savers.h); 0 is none. */
export const SAVERS = ["Off", "Breathe", "Waves", "Cycle", "Fire", "Rain", "Sparkle", "Ripples", "Plasma", "Comet", "Mix of all"];
/** In the firmware's order (intros.h): what the pads show at power-on; 0 is none. */
export const INTROS = ["Off", "Sweep", "Count-in", "Level meter", "Drum hit", "Arpeggio"];
export const SAVER_UNIT = 15;                           // seconds; its delay counts in these, 1..127
// the Pocket keeps 7 bits of each of R, G and B
const toBytes = (colors) => colors.flatMap((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) >> 1));
const toColors = (b) => Array.from({ length: PRESETS }, (_, n) => "#" + b.slice(3 * n, 3 * n + 3).map((x) => ((x << 1) | (x >> 6)).toString(16).padStart(2, "0")).join(""));
export const sameColors = (a, b) => toBytes(a).every((x, i) => x === toBytes(b)[i]);

/** { channel: 0..15, aftertouch: 0..2, velMin, velMax: 1..127, notes: 16 x 0..127, pad 1 first } */
export const defaultPreset = (n) => ({ channel: n, aftertouch: 1, velMin: 1, velMax: 127, notes: scaleNotes(36, "Chromatic") });
export const samePreset = (a, b) => encode(a).every((x, i) => x === encode(b)[i]);
export const copyPreset = (p) => ({ ...p, notes: [...p.notes] });

/** The pads' notes going up a scale from `from` on pad 1; null when they leave MIDI's range. */
export function scaleNotes(from, scale) {
  const s = SCALES[scale], notes = Array.from({ length: PADS }, (_, i) => from + 12 * Math.floor(i / s.length) + s[i % s.length]);
  return notes.at(-1) > 127 ? null : notes;
}

export const encode = (p) => [p.channel, p.aftertouch, p.velMin, p.velMax, ...p.notes];
const decode = (b) => ({ channel: b[0], aftertouch: b[1], velMin: b[2], velMax: b[3], notes: [...b.slice(4, 4 + PADS)] });
const SIZE = 4 + PADS, HEAD = [0xf0, 0x7d, 0x50, 0x50];

export class PresetError extends Error {}

/** A Pocket with SMC-PAD Pocket FM. `onnote(note, on)`: a pad is hit or let go; `onchoose(n)`: a preset was chosen on its pads. */
export class PresetLink {
  /** [input, output] of the Pocket's MIDI port, or null. */
  static ports(access) {
    const extra = (p) => /^MIDI(IN|OUT)\d/.test(p.name || "");     // Windows' name for a second cable: the main one first
    const input = [...access.inputs.values()].filter((p) => OPEN_NAME.test(p.name || "") && p.state !== "disconnected")
      .sort((a, b) => extra(a) - extra(b))[0];
    const output = input && [...access.outputs.values()].find((p) => portKey(p.name) === portKey(input.name) && p.state !== "disconnected");
    return output ? [input, output] : null;
  }

  constructor(input, output) {
    Object.assign(this, { input, output, onnote: null, onchoose: null, waiting: null, queue: Promise.resolve() });
    this.listener = ({ data }) => this.#in(data);
    input.addEventListener("midimessage", this.listener);
  }

  close() {
    this.input.removeEventListener("midimessage", this.listener);
  }

  #in(d) {
    if (HEAD.every((x, i) => d[i] === x)) {
      if (this.waiting?.code === d[4]) this.waiting.resolve([...d.slice(5, -1)]);
      else if (d[4] === 0x43 && d[5] < PRESETS) this.onchoose?.(d[5]);
    } else if ((d[0] & 0xe0) === 0x80) this.onnote?.(d[1], (d[0] & 0x10) !== 0 && d[2] > 0);
  }

  /** One question at a time; the answer's code is the question's + 0x40; rejects with PresetError("silent") after `ms`. */
  ask(code, body = [], ms = 1500) {
    return this.#ask(code, body, ms);
  }

  #ask(code, body = [], ms = 1500) {
    const job = this.queue.then(() => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new PresetError("silent")), ms);
      this.waiting = { code: code + 0x40, resolve: (r) => { clearTimeout(timer); resolve(r); } };
      try { this.output.send([...HEAD, code, ...body, 0xf7]); } catch (e) { clearTimeout(timer); reject(e); }
    })).finally(() => { this.waiting = null; });
    this.queue = job.catch(() => {});
    return job;
  }

  /** { current, menuPads, saver, delay, intro, colors, presets }; saver: 0..10, delay: seconds; intro: 0..5; menuPads: [] no menu, [1..16] its own pad, [a, b] held together; colors: "#rrggbb" for each preset */
  async read() {
    const r = await this.#ask(1);
    if (r[0] !== 7 || r.length !== 7 + 3 * PRESETS + PRESETS * SIZE) throw new PresetError("version");
    return { current: r[1], menuPads: [r[2], r.at(-2)].filter(Boolean), intro: r.at(-1), saver: r[3], delay: r[4] * SAVER_UNIT, colors: toColors(r.slice(5)), presets: Array.from({ length: PRESETS }, (_, n) => decode(r.slice(5 + 3 * PRESETS + n * SIZE))) };
  }

  async write(n, preset) {
    const r = await this.#ask(2, [n, ...encode(preset)], 3000);
    if (r[0] !== n || r[1] !== 1) throw new PresetError("refused");
  }

  async select(n) {
    const r = await this.#ask(3, [n], 3000);
    if (r[0] !== n || r[1] !== 1) throw new PresetError("refused");
  }

  async setColors(colors) {
    const r = await this.#ask(5, toBytes(colors), 3000);
    if (r[0] !== 1) throw new PresetError("refused");
  }

  async setSaver(saver, delay) {
    const r = await this.#ask(8, [saver, delay / SAVER_UNIT], 3000);
    if (r[0] !== saver || r[1] !== 1) throw new PresetError("refused");
  }

  /** Shows it for 10 s, or until a pad is hit. */
  async preview(saver) {
    const r = await this.#ask(9, [saver]);
    if (r[1] !== 1) throw new PresetError("refused");
  }

  async setIntro(intro) {
    const r = await this.#ask(10, [intro], 3000);
    if (r[0] !== intro || r[1] !== 1) throw new PresetError("refused");
  }

  /** Shows it now, once. */
  async previewIntro(intro) {
    const r = await this.#ask(11, [intro]);
    if (r[1] !== 1) throw new PresetError("refused");
  }

  /** [] for no menu, one pad that only opens it, or two that play and open it when held together. */
  async setMenuPads(pads) {
    const body = [pads[0] || 0, pads[1] || 0], r = await this.#ask(4, body, 3000);
    if (r[0] !== body[0] || r[1] !== 1) throw new PresetError("refused");
  }
}
