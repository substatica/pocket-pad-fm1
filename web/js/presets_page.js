// SPDX-License-Identifier: MIT
// The preset editor. The tab that is open is also the preset the Pocket plays; edits stay here until they are saved.
import * as P from "./presets.js";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

let midi = null, link = null, busy = false;
let saved = [], edit = [], current = 0;                 // as on the Pocket; as on the page
let savedMenu = [], menu = [];                          // the menu's pads: none, its own, or two held together
const menuChoice = { 1: [16], 2: [13, 16] };            // the pads to offer for one and for two
const sameMenu = () => menu.join() === savedMenu.join();
const setMenu = (pads) => { menu = pads; if (pads.length) menuChoice[pads.length] = pads; };
let savedColors = P.PALETTES.Classic, colors = savedColors;
let savedSaver = { saver: 0, delay: 120 }, saver = savedSaver;                 // delay in seconds
const saverDirty = () => saver.saver !== savedSaver.saver || saver.delay !== savedSaver.delay;
let savedIntro = 1, intro = savedIntro;                                     // intros.h: Sweep as made
const dirty = (n) => !P.samePreset(saved[n], edit[n]);
const settingsDirty = () => !sameMenu() || !P.sameColors(colors, savedColors) || saverDirty() || intro !== savedIntro;
const anyDirty = () => settingsDirty() || edit.some((_, n) => dirty(n));

function msg(card, text, kind = "") {
  const m = $(`#${card} .msg`);
  m.textContent = text;
  m.className = "msg " + kind;
}

// ------------------------------------------------------------------------------ the form, made once

const tabs = Array.from({ length: P.PRESETS }, (_, n) => el("button", { type: "button", onclick: () => run(() => choose(n)) }));
$("#tabs").append(...tabs);
const padBoxes = [];
for (let row = 3; row >= 0; row--) for (let col = 0; col < 4; col++) {
  const pad = row * 4 + col, name = el("b"), input = el("input", { type: "number", min: 0, max: 127, required: true });
  input.oninput = () => change(input, (p, v) => { p.notes[pad] = v; });
  padBoxes[pad] = { box: el("label", {}, `Pad ${pad + 1}`, input, name), input, name };
  $("#pads").append(padBoxes[pad].box);
}
const options = (sel, texts) => $(sel).append(...texts.map((t, i) => el("option", { value: i, textContent: t })));
options("#channel", Array.from({ length: 16 }, (_, i) => i + 1));
options("#aftertouch", P.AFTERTOUCH);
options("#from", Array.from({ length: 128 }, (_, i) => `${P.noteName(i)} (${i})`));
$("#from").value = 36;
$("#scale").append(...Object.keys(P.SCALES).map((s) => el("option", { textContent: s })));

/** An edit of the open preset. A number that is not valid yet stays in its box, and blocks saving. */
function change(input, set) {
  const v = input.validity;                             // (its custom error is about the value before)
  if (!(v.badInput || v.rangeUnderflow || v.rangeOverflow || v.stepMismatch) && input.value !== "") set(edit[current], Number(input.value));
  msg("editor", "");
  render(input);
}
$("#channel").onchange = (e) => change(e.target, (p, v) => { p.channel = v; });
$("#aftertouch").onchange = (e) => change(e.target, (p, v) => { p.aftertouch = v; });
$("#velMin").oninput = (e) => change(e.target, (p, v) => { p.velMin = v; });
$("#velMax").oninput = (e) => change(e.target, (p, v) => { p.velMax = v; });

options("#menu", ["Nothing (off)", "One pad of its own", "Two pads held together"]);
for (const s of ["#menuPad", "#menuPad2"]) options(s, Array.from({ length: P.PADS }, (_, i) => `Pad ${i + 1}`));
$("#menu").onchange = () => {
  setMenu(menuChoice[$("#menu").value] || []);
  msg("editor", "");
  render();
};
$("#menuPad").onchange = $("#menuPad2").onchange = (e) => {
  const i = e.target.id === "menuPad" ? 0 : 1, pad = Number(e.target.value) + 1;
  setMenu(menu.map((p, n) => (n === i ? pad : p === pad ? menu[i] : p)));         // (the other one's pad: they change places)
  msg("editor", "");
  render();
};

const swatch = (c) => { const i = el("i"); i.style.background = c; return i; };
/** A small FM-1: its body, with its keys. */
const fm1 = (body, keys) => {
  const i = el("i", { className: "fm1" }, swatch(keys));
  i.style.background = body;
  return i;
};
const setColors = (c) => { colors = c; msg("editor", ""); render(); };
const paletteButtons = Object.entries(P.PALETTES).map(([name, c]) =>
  el("button", { type: "button", onclick: () => setColors(c) }, el("span", { className: "swatches" }, ...c.map(swatch)),
    el("span", { className: "name" }, ...(P.FM1[name] ? [fm1(...P.FM1[name])] : []), name)));
$("#palettes").append(...paletteButtons);
const colorInputs = Array.from({ length: P.PRESETS }, (_, n) => el("input", { type: "color", oninput: (e) => setColors(colors.with(n, e.target.value)) }));
$("#colors").append(...colorInputs.map((input, n) => el("label", {}, `Preset ${n + 1}`, input)));

options("#saver", P.SAVERS);
const seconds = (s) => (s < 60 ? `${s} seconds` : s === 60 ? "1 minute" : `${s / 60} minutes`);
$("#delay").append(...[15, 30, 60, 120, 300, 600, 1200, 1800].map((s) => el("option", { value: s, textContent: seconds(s) })));
$("#saver").onchange = $("#delay").onchange = (e) => {
  saver = { saver: Number($("#saver").value), delay: Number($("#delay").value) };
  msg("editor", "");
  render();
  if (e.target.id === "saver") run(() => link.preview(saver.saver));
};
$("#b-preview").onclick = () => run(() => link.preview(saver.saver));
options("#intro", P.INTROS);
$("#intro").onchange = () => {
  intro = Number($("#intro").value);
  msg("editor", "");
  render();
  if (intro) run(() => link.previewIntro(intro));
};
$("#b-intro").onclick = () => run(() => link.previewIntro(intro));

/** `typing`: the box being typed in, left as it is. */
function render(typing) {
  const on = !!link;
  $("#editor").hidden = !edit.length;
  $("#connect").hidden = on;
  $("#b-connect").disabled = busy;
  if (!edit.length) return;
  const p = edit[current];
  tabs.forEach((b, n) => {
    b.setAttribute("aria-pressed", n === current);
    b.replaceChildren(`Preset ${n + 1}`, el("span", { textContent: `Channel ${edit[n].channel + 1}${dirty(n) ? ", not saved" : ""}` }), swatch(colors[n]));
    b.disabled = busy || !on;
  });
  const put = (input, v) => { if (input !== typing) input.value = v; };
  put($("#channel"), p.channel);
  put($("#aftertouch"), p.aftertouch);
  put($("#velMin"), p.velMin);
  put($("#velMax"), p.velMax);
  $("#velMin").setCustomValidity(p.velMin > p.velMax ? "The softest hit must not be louder than the hardest." : "");
  $("#vel").textContent = p.velMin === p.velMax ? "Velocity, the same for every hit" : "Velocity, softest to hardest hit";
  padBoxes.forEach(({ input, name }, i) => {
    put(input, p.notes[i]);
    const own = menu.length === 1 && i + 1 === menu[0];
    input.disabled = own;
    name.textContent = own ? "Menu" : P.noteName(p.notes[i]);
  });
  paletteButtons.forEach((b, i) => b.setAttribute("aria-pressed", P.sameColors(colors, Object.values(P.PALETTES)[i])));
  colorInputs.forEach((input, n) => { input.value = colors[n]; });
  $("#saver").value = saver.saver;
  if (![...$("#delay").options].some((o) => Number(o.value) === saver.delay)) $("#delay").append(el("option", { value: saver.delay, textContent: seconds(saver.delay) }));
  $("#delay").value = saver.delay;
  $("#saver").disabled = !on;
  $("#delayBox").hidden = $("#b-preview").hidden = !saver.saver;
  $("#b-preview").disabled = busy || !on;
  $("#intro").value = intro;
  $("#intro").disabled = !on;
  $("#b-intro").hidden = !intro;
  $("#b-intro").disabled = busy || !on;
  const [a, b] = menu;
  $("#menu").value = menu.length;
  $("#menuPadName").textContent = b ? "Pads" : "Menu pad";
  $("#menuPadBox").hidden = !a;
  $("#menuPad2Box").hidden = !b;
  if (a) $("#menuPad").value = a - 1;
  if (b) $("#menuPad2").value = b - 1;
  const then = "and the top row lights up. Then tap pad 13, 14, 15 or 16 for preset 1, 2, 3 or 4.", cancel = " Any other pad, or waiting 5 seconds, cancels.";
  $("#menuHelp").textContent = !a ? "Every pad plays its note. Presets change only here, or at power-on."
    : b ? `Hold pads ${a} and ${b} together for half a second ${then}${cancel} Both pads still play their notes, also when they open the menu.`
    : `Tap pad ${a} ${then}` + (a > 12 ? ` (For preset ${a - 12}, tap pad ${a} twice.)` : "") + `${cancel} Pad ${a} plays no note in any preset.`;
  $("#b-save").disabled = busy || !on || !anyDirty();
  $("#b-undo").disabled = busy || !(dirty(current) || settingsDirty());
  $("#b-default").disabled = busy || P.samePreset(p, P.defaultPreset(current));
}

// ------------------------------------------------------------------------------ the Pocket

async function run(job) {
  if (busy) return;
  busy = true;
  render();
  try {
    await job();
  } catch (e) {
    const silent = e instanceof P.PresetError && e.message === "silent";
    msg(link ? "editor" : "connect", silent ? "The Pocket did not answer. Check that it is switched on and plugged in, and try again."
      : e instanceof P.PresetError ? "The Pocket could not store that. Try again." : `Something went wrong: ${e.message}`, "bad");
    if (!(e instanceof P.PresetError)) console.error(e);
  }
  busy = false;
  render();
}

async function connect() {
  msg("connect", "Looking for the Pocket…");
  if (!midi) {
    try {
      midi = await navigator.requestMIDIAccess({ sysex: true });
    } catch {
      return msg("connect", "The browser refused access to MIDI devices. Allow it in this site's settings, then reload the page.", "bad");
    }
    midi.addEventListener("statechange", () => { if (link && !P.PresetLink.ports(midi)) lost(); });
  }
  const ports = P.PresetLink.ports(midi);
  if (!ports) return msg("connect", "No Pocket found. Check that it is switched on and that the cable carries data.", "bad");
  const l = new P.PresetLink(...ports);
  let r;
  try {
    r = await l.read();
  } catch (e) {
    l.close();
    if (!(e instanceof P.PresetError)) throw e;
    return msg("connect", "The Pocket is there, but its firmware did not answer. Close other programs that use it, or install the current SMC-PAD Pocket FM with the flash page.", "bad");
  }
  const kept = edit.map((p, n) => (dirty(n) ? p : null));       // edits from before an unplugging
  saved = r.presets;
  edit = saved.map((p, n) => kept[n] || P.copyPreset(p));
  current = r.current;
  if (!saverDirty()) saver = { saver: r.saver, delay: r.delay };
  savedSaver = { saver: r.saver, delay: r.delay };
  if (intro === savedIntro) intro = r.intro;
  savedIntro = r.intro;
  if (P.sameColors(colors, savedColors)) colors = r.colors;
  savedColors = r.colors;
  if (sameMenu()) setMenu(r.menuPads);                          // (else: an edit from before, too)
  savedMenu = r.menuPads;
  link = l;
  link.onchoose = opened;
  link.onnote = (note, on) => saved[current].notes.forEach((x, i) => { if (x === note && (savedMenu.length !== 1 || i + 1 !== savedMenu[0])) padBoxes[i].box.classList.toggle("hit", on); });
  msg("connect", "");
  msg("editor", "Connected.", "good");
}

function lost() {
  link.close();
  link = null;
  padBoxes.forEach(({ box }) => box.classList.remove("hit"));
  msg("editor", "");
  msg("connect", "The Pocket is gone. Plug it in and connect again" + (anyDirty() ? "; your changes are still here." : "."), "bad");
  render();
}

async function choose(n) {
  if (n === current || !ready()) return;
  await link.select(n);
  opened(n);
}
function opened(n) {
  current = n;
  padBoxes.forEach(({ box }) => box.classList.remove("hit"));
  msg("editor", "");
  render();
}

/** Is every box valid? Otherwise the browser points at the one that is not. */
const ready = () => [...document.querySelectorAll("#editor input")].every((i) => i.reportValidity());

async function save() {
  if (!ready()) return;
  for (let n = 0; n < P.PRESETS; n++) {
    if (!dirty(n)) continue;
    const p = P.copyPreset(edit[n]);
    await link.write(n, p);
    saved[n] = p;
  }
  if (!sameMenu()) {
    const pads = menu;
    await link.setMenuPads(pads);
    savedMenu = pads;
  }
  if (!P.sameColors(colors, savedColors)) {
    const c = colors;
    await link.setColors(c);
    savedColors = c;
  }
  if (saverDirty()) {
    const s = saver;
    await link.setSaver(s.saver, s.delay);
    savedSaver = s;
  }
  if (intro !== savedIntro) {
    const i = intro;
    await link.setIntro(i);
    savedIntro = i;
  }
  msg("editor", "Saved to the Pocket.", "good");
}

$("#b-connect").onclick = () => run(connect);
$("#b-save").onclick = () => run(save);
$("#b-undo").onclick = () => { saver = savedSaver; intro = savedIntro; colors = savedColors; setMenu(savedMenu); edit[current] = P.copyPreset(saved[current]); msg("editor", ""); render(); };
$("#b-default").onclick = () => { edit[current] = P.defaultPreset(current); msg("editor", ""); render(); };
$("#b-fill").onclick = () => {
  const notes = P.scaleNotes(Number($("#from").value), $("#scale").value);
  if (!notes) return msg("editor", "That scale runs past the highest MIDI note (127). Start lower.", "bad");
  edit[current].notes = notes;
  msg("editor", "");
  render();
};
window.addEventListener("beforeunload", (e) => { if (edit.length && anyDirty()) e.preventDefault(); });

if (!navigator.requestMIDIAccess) {
  $("#browser").hidden = false;
  $("#browser").textContent = window.isSecureContext ? "This browser has no Web MIDI. Open this page in Chrome or Edge on a computer."
    : "Open this page over https or from localhost: the browser blocks MIDI otherwise.";
  $("#b-connect").disabled = true;
}
render();
