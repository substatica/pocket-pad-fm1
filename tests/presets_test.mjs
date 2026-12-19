// The presets: the page's protocol module against the real firmware code in a simulator.
//   bash tests/build_sim.sh (Linux or WSL), then  node --test tests/presets_test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as P from "../web/js/presets.js";

const root = fileURLToPath(new URL("../", import.meta.url)), bin = path.join(root, "build", "sim-PocketHost");
const skip = fs.existsSync(bin) ? false : "no build/sim-PocketHost: run tests/build_sim.sh";
const win = process.platform === "win32";
const lin = (p) => (win ? p.replace(/^(\w):/, (_, d) => `/mnt/${d.toLowerCase()}`).replaceAll("\\", "/") : p);
const CONNECTED = 2;

/** One simulated Pocket. Each run() is a switching on; the storage stays. Without an intro unless `asMade`. */
class Pocket {
  constructor({ asMade = false } = {}) {
    this.intro = asMade ? [] : ["POCKET_INTRO=0"];
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "pocket-presets-"));
    test.after(() => fs.rmSync(this.dir, { recursive: true, force: true }));
  }
  run(events, ms = 1500, host = 0, ...env) {
    const sc = path.join(this.dir, "scenario"), store = path.join(this.dir, "store");
    fs.writeFileSync(sc, events.join("\n") + "\n");
    const cmd = ["env", `POCKET_STORE=${lin(store)}`, `POCKET_HOST=${host}`, ...this.intro, ...env, lin(bin), lin(sc), String(ms)];
    const out = execFileSync(win ? "wsl" : cmd[0], win ? ["-d", process.env.WSL_DISTRO || "Ubuntu", "--", ...cmd] : cmd.slice(1),
      { env: { ...process.env, MSYS_NO_PATHCONV: "1" }, maxBuffer: 1 << 26 });
    const lines = out.toString().trim().split("\n").map((l) => JSON.parse(l));
    return { midi: lines.filter((l) => l.midi).map((l) => l.midi), sysex: lines.filter((l) => l.sysex).flatMap((l) => l.sysex),
      pads: lines.filter((l) => l.pads).at(-1).pads, frames: lines.filter((l) => l.pads), at: (t) => lines.filter((l) => l.pads && l.t >= t)[0].pads };
  }
  /** Web MIDI as the page sees it: every message reaches a Pocket that was just switched on. */
  link() {
    const listeners = new Set();
    const input = { name: "SMC-PAD Pocket MIDI", addEventListener: (_, f) => listeners.add(f), removeEventListener: (_, f) => listeners.delete(f) };
    const output = { name: "SMC-PAD Pocket MIDI", send: (b) => {
      const { sysex } = this.run([`400 midi ${b.map((x) => x.toString(16)).join(" ")}`], 800);
      if (sysex.length) queueMicrotask(() => listeners.forEach((f) => f({ data: Uint8Array.from(sysex) })));
    } };
    const access = { inputs: new Map([["i", input]]), outputs: new Map([["o", output]]) };
    return new P.PresetLink(...P.PresetLink.ports(access));
  }
}
const hit = (pad, t = 500, vel = 100, raw = 200) => [`${t} pad ${pad} down ${vel} ${raw}`, `${t + 100} pad ${pad} up`];
/** Which of R, G and B are lit at least half as much as the strongest. */
const hue = (c) => { const p = [c >> 16, (c >> 8) & 255, c & 255]; return ["r", "g", "b"].filter((_, i) => p[i] * 2 >= Math.max(...p)).join(""); };
const notes = (r) => r.midi.filter((m) => [0x80, 0x90].includes(m[0] & 0xf0));

test("as made: the four presets are channels 1 to 4, notes 36 to 51", { skip }, async () => {
  const r = await new Pocket({ asMade: true }).link().read();
  assert.equal(P.INTROS[r.intro], "Sweep", "the intro: Sweep");
  assert.equal(r.current, 0);
  assert.deepEqual(r.menuPads, [], "and no menu");
  assert.ok(P.sameColors(r.colors, P.PALETTES.Classic));
  assert.deepEqual(r.presets, [0, 1, 2, 3].map((n) => ({ channel: n, aftertouch: 1, velMin: 1, velMax: 127, notes: Array.from({ length: 16 }, (_, i) => 36 + i) })));
  assert.deepEqual(r.presets, [0, 1, 2, 3].map(P.defaultPreset));
});

test("a top-row pad held at power-on chooses its preset, plays nothing, and is remembered", { skip }, () => {
  const pad = new Pocket();
  for (const n of [2, 0, 3, 1]) {
    const r = pad.run([`0 pad ${12 + n} down 100 600`, `700 pad ${12 + n} up`, ...hit(5, 900)]);
    assert.deepEqual(notes(r), [[0x90 + n, 41, 100], [0x80 + n, 41, 0]]);
    const again = pad.run(hit(5));
    assert.deepEqual(notes(again), [[0x90 + n, 41, 100], [0x80 + n, 41, 0]]);
    assert.deepEqual(again.pads.map((c, i) => (c > again.pads[0] ? i : -1)).filter((i) => i >= 0), [12 + n], "its pad is the brighter one");
  }
});

test("other pads, or several, held at power-on choose nothing", { skip }, () => {
  const pad = new Pocket();
  for (const held of [[1], [11], [13, 14]]) {
    const r = pad.run([...held.map((p) => `0 pad ${p} down 100 600`), ...held.map((p) => `500 pad ${p} up`), ...hit(5, 900)]);
    assert.deepEqual(notes(r).slice(-2), [[0x90, 41, 100], [0x80, 41, 0]]);
  }
});

test("an edited preset is stored, plays at once and after a restart; the others stay", { skip }, async () => {
  const pad = new Pocket(), l = pad.link();
  const p = { channel: 9, aftertouch: 0, velMin: 40, velMax: 90, notes: P.scaleNotes(48, "Minor pentatonic") };
  await l.write(1, p);
  await l.select(1);
  const r = await l.read();
  assert.equal(r.current, 1);
  assert.deepEqual(r.presets, [P.defaultPreset(0), p, P.defaultPreset(2), P.defaultPreset(3)]);
  const played = pad.run([...hit(0, 500, 1), ...hit(1, 700, 127, 900), ...hit(6, 900, 64)]);
  assert.deepEqual(played.midi.filter((m) => m[0] >> 4 !== 8), [[0x99, 48, 40], [0x99, 51, 90], [0x99, 63, 65]], "range, and no aftertouch");
  const on = pad.run([`500 pad 0 down 100 200`, `600 midi f0 7d 50 50 2 1 ${P.encode({ ...p, channel: 2, notes: p.notes.map((n) => n + 1) }).map((x) => x.toString(16)).join(" ")} f7`,
    `700 pad 0 up`, ...hit(0, 900)]);
  assert.deepEqual(notes(on).map((m) => m.slice(0, 2)), [[0x99, 48], [0x89, 48], [0x92, 49], [0x82, 49]], "a held note ends as it began");
});

test("choosing a preset while a pad is held leaves no note on", { skip }, () => {
  const r = new Pocket().run([`500 pad 3 down 100 200`, `600 midi f0 7d 50 50 3 3 f7`, `800 pad 3 up`, ...hit(3, 900)]);
  assert.deepEqual(notes(r), [[0x90, 39, 100], [0x80, 39, 0], [0x93, 39, 100], [0x83, 39, 0]]);
});

test("channel aftertouch follows the hardest pad and returns to 0", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().write(0, { ...P.defaultPreset(0), channel: 4, aftertouch: 2 });
  const r = pad.run(["500 pad 0 down 100 500", "500 pad 1 down 100 900", "600 pressure 1 980", "700 pad 1 up", "800 pad 0 up"]);
  const at = r.midi.filter((m) => m[0] >= 0xd0).map((m) => [m[0], m[1]]);
  assert.ok(at.every(([s]) => s === 0xd4));
  assert.equal(Math.max(...at.map(([, v]) => v)), 127);
  assert.equal(at.at(-1)[1], 0);
  assert.ok(!r.midi.some((m) => m[0] >> 4 === 10));
  const swap = pad.run(["500 pad 0 down 100 900", "700 midi f0 7d 50 50 3 1 f7", "1000 pad 0 up"]);
  assert.deepEqual(swap.midi.filter((m) => m[0] >> 4 === 13).at(-1), [0xd4, 0, 0].slice(0, swap.midi.filter((m) => m[0] >> 4 === 13).at(-1).length), "also when the preset changes");
});

test("per-pad aftertouch is as before", { skip }, () => {
  const r = new Pocket().run(["500 pad 2 down 100 980", "700 pad 2 up"]);
  assert.ok(r.midi.some((m) => m[0] === 0xa0 && m[1] === 38 && m[2] === 127));
});

test("wrong messages change nothing and cannot harm", { skip }, async () => {
  const pad = new Pocket(), l = pad.link(), good = P.defaultPreset(0);
  for (const bad of [{ ...good, channel: 16 }, { ...good, aftertouch: 3 }, { ...good, velMin: 0 }, { ...good, velMin: 90, velMax: 20 }])
    await assert.rejects(l.write(0, bad), P.PresetError);
  await assert.rejects(l.write(4, good), P.PresetError);
  await assert.rejects(l.select(4), P.PresetError);
  for (const bad of [[17], [3, 17], [3, 3], [0, 3]]) await assert.rejects(l.setMenuPads(bad), P.PresetError);
  const junk = pad.run(["400 midi f0 f7", "410 midi f0 7d f7", "420 midi f0 7d 50 50 f7", "430 midi f0 7d 50 50 2 f7", "440 midi f0 7d 50 50 3 f7",
    `450 midi f0 ${"7d ".repeat(300)} f7`, "460 midi f0 7e 7f 6 1 f7", "470 midi 90 24 64", "480 midi f8"], 900);
  assert.deepEqual(junk.sysex, []);
  assert.deepEqual((await l.read()).presets, [0, 1, 2, 3].map(P.defaultPreset));
});

test("without a menu pad, pad 16 plays", { skip }, () => {
  assert.deepEqual(notes(new Pocket().run(hit(15))), [[0x90, 51, 100], [0x80, 51, 0]]);
});

test("the menu pad: tap it, tap a preset; nothing of that plays, as a device and as a host", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setMenuPads([16]);
  for (const host of [0, CONNECTED]) for (const n of [1, 2, 3, 0]) {
    const r = pad.run([...hit(15, 500), ...hit(12 + n, 900), ...hit(5, 1200)], 1600, host);
    assert.deepEqual(notes(r), [[0x90 + n, 41, 100], [0x80 + n, 41, 0]]);
    assert.deepEqual(r.sysex, host ? [] : [0xf0, 0x7d, 0x50, 0x50, 0x43, n, 1, 0xf7], "a computer is told");
    const lit = r.at(800);
    const was = (n + 3) % 4 === 3 ? 3 : n - 1, seen = [760, 900].map((t) => r.at(t)[12 + was]);      // (both halves of a blink)
    assert.equal(new Set(lit.slice(0, 12)).size, 1);
    assert.ok(seen.includes(lit[0]) && seen[0] !== seen[1], "the selected preset has the keys' colour, and blinks");
    assert.ok(lit.slice(12).every((c, i) => i === was || (c && hue(c) !== hue(lit[0]))), "the others have their own");
    assert.equal(hue(r.at(1100)[0]), hue(lit[12 + n]), "then all keys have the new preset's colour");
    assert.deepEqual(notes(pad.run(hit(5), 1500, host))[0], [0x90 + n, 41, 100], "remembered");
  }
});

test("another pad, or five seconds, closes the menu and changes nothing", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setMenuPads([16]);
  const other = pad.run([...hit(15, 500), ...hit(5, 900), ...hit(5, 1200)]);
  assert.deepEqual(notes(other), [[0x90, 41, 100], [0x80, 41, 0]], "the cancelling tap plays nothing, the next one does");
  const late = pad.run([...hit(15, 500), ...hit(13, 5600)], 6000);
  assert.deepEqual([5300, 5580].map((t) => hue(late.at(t)[14])), ["g", "r"], "lit until then");
  assert.deepEqual(notes(late), [[0x90, 49, 100], [0x80, 49, 0]]);
  const soon = pad.run([...hit(15, 500), ...hit(13, 5300), ...hit(5, 5600)], 6000);
  assert.equal(notes(soon)[0][0], 0x91);
});

test("a note held across the menu ends on its own channel; any pad can be the menu pad", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setMenuPads([1]);
  const r = pad.run(["500 pad 5 down 100 200", ...hit(0, 600), ...hit(14, 800), "1000 pad 5 up", ...hit(15, 1200)]);
  assert.deepEqual(notes(r), [[0x90, 41, 100], [0x80, 41, 0], [0x92, 51, 100], [0x82, 51, 0]]);
  const cancel = pad.run([...hit(0, 500), ...hit(0, 700), ...hit(5, 900)]);
  assert.deepEqual(notes(cancel), [[0x92, 41, 100], [0x82, 41, 0]], "outside the top row, the menu pad itself closes it");
  await pad.link().setMenuPads([]);
  assert.equal(notes(pad.run(hit(0)))[0][1], 36);
});

/** Both pads down at `t`, `gap` ms apart, let go together at `until`. */
const hold = (a, b, t, until, gap = 30) => [`${t} pad ${a} down 100 200`, `${t + gap} pad ${b} down 100 200`, `${until} pad ${a} up`, `${until + 5} pad ${b} up`];

test("two menu pads: they play, and open the menu held together; a tap then chooses", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setMenuPads([13, 16]);
  assert.deepEqual((await pad.link().read()).menuPads, [13, 16]);
  for (const host of [0, CONNECTED]) for (const n of [1, 0]) {
    const was = 1 - n, r = pad.run([...hold(12, 15, 500, 1400), ...hit(12 + n, 1800), ...hit(5, 2100)], 2500, host);
    assert.deepEqual(notes(r), [[0x90 + was, 48, 100], [0x90 + was, 51, 100], [0x80 + was, 48, 0], [0x80 + was, 51, 0], [0x90 + n, 41, 100], [0x80 + n, 41, 0]]);
    assert.notEqual(hue(r.at(900)[14]), "g", "not yet");
    assert.equal(hue(r.at(1100)[14]), "g", "open after half a second, the pads still held");
    assert.equal(hue(r.at(1700)[14]), "g", "and after they are let go");
    assert.equal(hue(r.at(2050)[14]), hue(r.at(2050)[0]), "closed");
  }
});

test("two menu pads: hits, rolls, one pad alone and other pads open nothing", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setMenuPads([1, 6]);
  const closed = (r, ...ts) => ts.forEach((t) => assert.notEqual(hue(r.at(t)[14]), "g", `at ${t}`));
  const hits = pad.run([0, 1, 2, 3, 4, 5].flatMap((i) => hold(0, 5, 500 + i * 450, 900 + i * 450, 0)), 3600);
  assert.equal(notes(hits).length, 24, "every hit plays");
  closed(hits, 950, 1400, 2000, 2800, 3500);
  closed(pad.run([...hold(0, 3, 500, 2000)], 2300), 1200, 1900);
  closed(pad.run(["500 pad 0 down 100 200", ...[700, 1000, 1300].flatMap((t) => hit(5, t)), "1900 pad 0 up"], 2300), 1250, 1550, 1850);
  const again = pad.run([...hold(5, 0, 500, 7000)], 7300);
  assert.equal(hue(again.at(1200)[14]), "g", "in either order");
  closed(again, 6500, 7200);
  assert.deepEqual(again.sysex, [], "held on: it closes by itself, once, and nothing is chosen");
});

test("a menu pad stored by an older version is still the menu pad", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setMenuPads([16]);
  const store = path.join(pad.dir, "store"), b = fs.readFileSync(store);
  assert.equal(b.readInt32LE(5 * 4), 2);
  b.writeInt32LE(1, 5 * 4);
  fs.writeFileSync(store, b);
  assert.deepEqual((await pad.link().read()).menuPads, [16]);
});

test("an FM-1 can set the menu's pads for as long as it is attached; nothing of it is stored", { skip }, async () => {
  const pad = new Pocket(), l = pad.link();
  await l.setMenuPads([16]);
  const ok = (p) => [0xf0, 0x7d, 0x50, 0x50, 0x44, p, 1, 0xf7];
  const off = pad.run([`500 ${ID} 4 0 f7`, ...hit(15, 700)], 1200, CONNECTED);
  assert.deepEqual(off.sysex, ok(0));
  assert.equal(notes(off)[0][1], 51, "no menu: pad 16 plays");
  const two = pad.run([`500 ${ID} 4 1 4 f7`, `560 ${ID} 1 f7`, ...hold(0, 3, 700, 1400), ...hit(13, 1700)], 2100, CONNECTED);
  assert.deepEqual(two.sysex.slice(0, 8), ok(1));
  assert.deepEqual([two.sysex[8 + 5], two.sysex[8 + 7], two.sysex.at(-11)], [7, 1, 4], "it reads what it has set");
  assert.deepEqual(two.sysex.slice(-8), [0xf0, 0x7d, 0x50, 0x50, 0x43, 1, 1, 0xf7], "and is told of the choice");
  const bad = pad.run([`500 ${ID} 4 5 5 f7`, ...hit(15, 700)], 1200, CONNECTED);
  assert.deepEqual([bad.sysex[6], notes(bad).length], [0, 0], "refused: the player's own stays");
  assert.deepEqual((await l.read()).menuPads, [16], "the player's own is what is stored");
});

test("the palette: stored, shown at once and after a restart; trouble blinks in its own colour", { skip }, async () => {
  const pad = new Pocket(), l = pad.link();
  for (const colors of Object.values(P.PALETTES)) {
    await l.setColors(colors);
    assert.ok(P.sameColors((await l.read()).colors, colors));
    assert.equal(new Set(colors).size, 4);
  }
  await l.setColors(["#0000ff", "#00ff00", "#ff0000", "#ffffff"]);
  assert.deepEqual(pad.run([]).pads.slice(0, 13), [...Array(12).fill(0x000014), 0x00005a]);
  const red = pad.run([], 1500, 3);
  assert.deepEqual(new Set([600, 900].map((t) => red.at(t)[0])), new Set([0, 0x280000]));
});

const ID = "midi f0 7d 50 50", grey = (c) => (c & 255) * 0x010101 === c && c > 0;

test("notes from the other end light the preset's pads, as a device and as a host", { skip }, () => {
  for (const host of [0, CONNECTED]) {
    const r = new Pocket().run(["500 midi 90 25 7f", "520 midi 90 24 40", "525 midi 80 24 0", "530 midi 91 26 7f", "800 midi 90 25 0"], 1200, host);
    const lit = r.at(560);
    assert.equal(lit[1], 0x404040);
    assert.ok(grey(lit[0]) && lit[0] < lit[1], "softer, and seen although it was short");
    assert.ok(!grey(lit[2]), "another channel");
    assert.equal(r.at(700)[0], lit[4]);
    assert.equal(r.at(700)[1], 0x404040, "until its note-off");
    assert.equal(r.at(900)[1], lit[4]);
    assert.deepEqual(notes(r), [], "and nothing is sent back");
  }
});

test("the other end takes over colours, dark too, and gives them back", { skip }, () => {
  for (const host of [0, CONNECTED]) {
    const r = new Pocket().run([`500 ${ID} 6 0 0 0 0 1 0 0 7f 10 7f 0 0 f7`, "600 pad 4 down 100 900", "650 pad 4 up", `900 ${ID} 7 f7`], 1300, host);
    const c = r.at(600);
    assert.deepEqual(c, [0x7f, ...Array(14).fill(0), 0x7f0000]);
    assert.deepEqual(r.at(640), c, "a hit changes nothing there");
    assert.equal(notes(r).length, 2, "but plays");
    assert.equal(hue(r.at(1000)[4]), "r");
  }
});

test("the menu pad and the open menu stay the Pocket's", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setMenuPads([16]);
  const r = pad.run([`500 ${ID} 6 0 0 0 7f f7`, ...hit(15, 700), ...hit(13, 1200)], 1700, CONNECTED);
  assert.deepEqual([...new Set(r.at(600).slice(0, 15))], [0x7f]);
  assert.equal(hue(r.at(600)[15]), "r", "the menu pad keeps the preset's colour");
  const open = r.at(1000);
  assert.deepEqual([...new Set(open.slice(0, 12))], [0x7f], "the other keys stay the FM-1's");
  assert.deepEqual(open.slice(12).map(hue), ["r", "rg", "g", "b"]);
  assert.deepEqual([...new Set(r.at(1500).slice(0, 15))], [0x7f]);
  assert.deepEqual(r.sysex, [0xf0, 0x7d, 0x50, 0x50, 0x43, 1, 1, 0xf7], "it is told of the new preset, as it has spoken first");
});

test("an FM-1 can read the presets but not change what is stored", { skip }, async () => {
  const pad = new Pocket(), all = P.encode({ ...P.defaultPreset(0), channel: 7 }).map((x) => x.toString(16)).join(" ");
  const r = pad.run([`500 ${ID} 2 0 ${all} f7`, `560 ${ID} 5 ${"1 ".repeat(12)} f7`], 1000, CONNECTED);
  assert.deepEqual(r.sysex, []);
  const now = await pad.link().read();
  assert.deepEqual([now.current, now.menuPads, now.presets[0].channel], [0, [], 0]);
  assert.equal(pad.run([`500 ${ID} 1 f7`], 1000, CONNECTED).sysex[4], 0x41);
});

test("an FM-1 can switch presets: at once, answered, and not stored", { skip }, () => {
  const pad = new Pocket();
  const r = pad.run(["500 pad 5 down 100 200", `600 ${ID} 3 2 f7`, "700 pad 5 up", ...hit(5, 800), `1000 ${ID} 3 4 f7`], 1400, CONNECTED);
  assert.deepEqual(notes(r), [[0x90, 41, 100], [0x80, 41, 0], [0x92, 41, 100], [0x82, 41, 0]]);
  assert.deepEqual(r.sysex, [0xf0, 0x7d, 0x50, 0x50, 0x43, 2, 1, 0xf7, 0xf0, 0x7d, 0x50, 0x50, 0x43, 4, 0, 0xf7]);
  assert.equal(hue(r.at(900)[0]), "g");
  assert.deepEqual(notes(pad.run(hit(5)))[0], [0x90, 41, 100], "after a restart, the player's own");
});

test("a preset the FM-1 switched to is stored once the player chooses it", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setMenuPads([16]);
  pad.run([`500 ${ID} 3 2 f7`, ...hit(15, 700), ...hit(14, 900)], 1300, CONNECTED);
  assert.deepEqual(notes(pad.run(hit(5)))[0], [0x92, 41, 100]);
});

test("all white is no brighter in all than sixteen hit pads; odd light messages do no harm", { skip }, () => {
  const all = Array.from({ length: 16 }, (_, i) => `${(i + 1).toString(16)} 7f 7f 7f`).join(" ");
  const r = new Pocket().run([`500 ${ID} 6 0 7f 7f 7f ${all} f7`, `900 ${ID} 6 1 2 f7`, `910 ${ID} 6 11 1 1 1 7f 1 1 1 f7`, `920 ${ID} 6 f7`], 1200);
  assert.deepEqual(r.at(700), Array(16).fill(0x404040));
  assert.deepEqual(r.at(1100), r.at(700));
});

const still = (r, from, to) => new Set(r.frames.filter((f) => f.t >= from && f.t < to).map((f) => f.pads.join())).size === 1;

test("the screen saver: after its delay, until a hit, which plays; stored", { skip }, async () => {
  const pad = new Pocket(), l = pad.link();
  let s = await l.read();
  assert.deepEqual([s.saver, s.delay], [0, 120]);
  await l.setSaver(2, 30);
  s = await l.read();
  assert.deepEqual([s.saver, s.delay], [2, 30]);
  const r = pad.run([...hit(5, 10000), ...hit(5, 45000), ...hit(5, 46000)], 80000);
  assert.ok(still(r, 11000, 39900), "30 s from the last hit");
  assert.ok(!still(r, 40300, 44900));
  assert.ok(still(r, 46300, 75900), "ended by the hit");
  assert.ok(!still(r, 76300, 79900), "and again");
  assert.equal(notes(r).length, 6, "every hit plays");
  await l.setSaver(0, 30);
  assert.ok(still(pad.run([], 70000), 1000, 70000), "off is off");
  await assert.rejects(l.setSaver(P.SAVERS.length, 30), P.PresetError);
  await assert.rejects(l.setSaver(1, 0), P.PresetError);
});

test("the screen saver stays away from the FM-1's colours, trouble and lit notes", { skip }, async () => {
  const pad = new Pocket();
  await pad.link().setSaver(3, 15);
  assert.ok(still(pad.run([`500 ${ID} 6 0 0 0 0 f7`], 40000, CONNECTED), 1000, 40000), "dark stays dark");
  assert.ok(!still(pad.run([], 40000, CONNECTED), 20000, 40000), "else it runs, also as a host");
  assert.ok(pad.run([], 40000, 3).frames.every((f) => new Set(f.pads).size === 1), "red blinks on");
  const playing = pad.run(Array.from({ length: 39 }, (_, i) => `${1000 * (i + 1)} midi 90 24 40\n${1000 * i + 1100} midi 80 24 0`), 40000, CONNECTED);
  assert.ok(new Set(playing.frames.filter((f) => f.t > 1000).map((f) => f.pads[9])).size === 1, "a playing sequencer puts it off");
});

test("every screen saver moves, is colourful and not too bright; a preview ends by itself or by a hit", { skip }, () => {
  for (let k = 1; k < P.SAVERS.length; k++) {
    const r = new Pocket().run([`500 ${ID} 9 ${k.toString(16)} f7`], 12000), f = r.frames.filter((x) => x.t > 1500 && x.t < 10400);
    assert.ok(new Set(f.map((x) => x.pads.join())).size > 40, `${P.SAVERS[k]} moves`);
    assert.ok(new Set(f.flatMap((x) => x.pads)).size > 20, `${P.SAVERS[k]} has many colours`);
    const sum = (x) => x.pads.reduce((s, c) => s + (c >> 16) + ((c >> 8) & 255) + (c & 255), 0);
    assert.ok(f.every((x) => sum(x) <= 3072) && f.some((x) => sum(x) > 60), P.SAVERS[k]);
    assert.ok(f.every((x) => x.pads.every((c) => Math.max(c >> 16, (c >> 8) & 255, c & 255) <= 110)), P.SAVERS[k]);
    assert.ok(still(r, 10700, 12000), `${P.SAVERS[k]} is over`);
  }
  const r = new Pocket().run([`500 ${ID} 9 3 f7`, ...hit(5, 3000)], 5000);
  assert.ok(!still(r, 1000, 2900) && still(r, 3300, 5000));
  assert.equal(notes(r).length, 2);
});

const lit = (pads) => pads.filter((c) => c).length;
const total = (pads) => pads.reduce((s, c) => s + (c >> 16) + ((c >> 8) & 255) + (c & 255), 0);

test("every intro: in the palette's colours, moves, not too bright, ends; then the pads fade in", { skip }, () => {
  const LENGTH = [0, 1320, 2450, 2000, 1500, 1620], START = 160;   // intros.h; setup() ends about 160 ms after power-on
  const pal = [[0x7f, 0, 0], [0, 0x7f, 0], [0, 0, 0x7f], [0x7f, 0x7f, 0]];  // red, green, blue, yellow
  const pad = new Pocket({ asMade: true });
  pad.run([`500 ${ID} 5 ${pal.flat().map((x) => x.toString(16)).join(" ")} f7`], 800);
  const normal = pad.run([], 6000, 0, "POCKET_INTRO=0").pads;
  for (let k = 1; k < P.INTROS.length; k++) {
    const r = pad.run([], LENGTH[k] + 1500, 0, `POCKET_INTRO=${k}`), name = P.INTROS[k];
    const during = r.frames.filter((f) => f.t > START && f.t < START + LENGTH[k] - 30);
    assert.ok(new Set(during.map((f) => f.pads.join())).size > 20, `${name} moves`);
    assert.ok(during.some((f) => lit(f.pads) >= 4), `${name} lights pads`);
    assert.ok(during.every((f) => total(f.pads) <= 3072 && f.pads.every((c) => Math.max(c >> 16, (c >> 8) & 255, c & 255) <= 110)), `${name}: not too bright`);
    const hues = new Set(during.flatMap((f) => f.pads.filter((c) => total([c]) > 30).map(hue)));
    assert.ok(["r", "g", "b"].filter((h) => hues.has(h)).length >= 2, `${name}: the palette's colours (${[...hues]})`);
    const fade = r.frames.filter((f) => f.t > START + LENGTH[k] + 20 && f.t < START + LENGTH[k] + 580).map((f) => total(f.pads));
    assert.ok(fade.length > 5 && fade.every((s, i) => !i || s >= fade[i - 1]) && fade[0] < fade.at(-1), `${name}: then a fade in`);
    assert.deepEqual(r.pads, normal, `${name}: then the pads' own lights`);
  }
});

test("the intro: stored and shown at power-on; Off is none; a hit ends it and plays; a preview", { skip }, async () => {
  const pad = new Pocket({ asMade: true }), l = pad.link();
  const first = pad.run([], 2500);
  assert.ok(first.at(300).join() !== first.pads.join(), "Sweep as made");
  await l.setIntro(0);
  assert.equal((await l.read()).intro, 0);
  const none = pad.run([], 2500);
  assert.ok(still(none, 200, 2500), "Off: the pads' own lights at once");
  await l.setIntro(3);
  assert.equal((await l.read()).intro, 3);
  const hitIt = pad.run([...hit(5, 400)], 1500);
  assert.deepEqual(notes(hitIt), [[0x90, 41, 100], [0x80, 41, 0]], "the hit plays");
  assert.ok(still(hitIt, 600, 1500), "and ends it, without a fade");
  await assert.rejects(l.setIntro(P.INTROS.length), P.PresetError);
  const shown = pad.run([`300 ${ID} 0b 4 f7`], 4000, 0, "POCKET_INTRO=0");
  assert.ok(still(shown, 200, 290) && !still(shown, 320, 1700) && still(shown, 2500, 4000), "a preview, once");
});

test("the intro gives way to the FM-1's colours", { skip }, () => {
  const r = new Pocket({ asMade: true }).run([`200 ${ID} 6 0 0 0 0 f7`], 2000, CONNECTED);
  assert.ok(r.frames.filter((f) => f.t > 260).every((f) => f.pads.every((c) => c === 0)), "dark at once");
});

test("unplugged, the pads keep the preset's colour, dimmer", { skip }, () => {
  const alone = new Pocket().run([], 1000, 0, "POCKET_ALONE=1").pads;
  assert.deepEqual(alone, Array.from({ length: 16 }, (_, i) => (i === 12 ? 0x1e0000 : 0x0a0000)));
});

test("as a USB host it plays the preset and stores nothing from the other end", { skip }, () => {
  const pad = new Pocket();
  const r = pad.run(["0 pad 14 down 100 600", "500 pad 14 up", "700 midi f0 7d 50 50 8 1 1 f7", ...hit(0, 900)], 1500, CONNECTED);
  assert.deepEqual(r.sysex, []);
  assert.deepEqual(r.midi, [[0xb2, 123, 0], [0x92, 36, 100], [0x82, 36, 0]]);
});

test("scales stay within MIDI's notes", () => {
  assert.deepEqual(P.scaleNotes(60, "Major").slice(0, 9), [60, 62, 64, 65, 67, 69, 71, 72, 74]);
  assert.equal(P.scaleNotes(112, "Chromatic").at(-1), 127);
  assert.equal(P.scaleNotes(113, "Chromatic"), null);
  assert.equal(P.noteName(36), "C2");
});

test("the colours of every palette can be told apart on the LEDs", () => {
  for (const [name, colors] of Object.entries(P.PALETTES)) {
    // (the firmware squares them for the LEDs, so they look as on a screen)
    const seen = colors.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255));
    for (let i = 0; i < 4; i++) for (let j = 0; j < i; j++)
      assert.ok(Math.hypot(...seen[i].map((x, k) => x - seen[j][k])) > 0.3, `${name}: ${colors[j]} and ${colors[i]}`);
  }
});
