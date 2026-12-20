// SPDX-License-Identifier: MIT
// The install page (install/index.html): one button. A Pocket running Pocket Pad FM-1 1.0 or later is updated over
// Web MIDI (update.js); a factory pad, an older Pocket Pad FM-1 or a pad in update mode is sent to the flash page,
// whose steps (a backup first, a power cycle, WebUSB) cannot be one click. And the way back: the factory firmware put
// back from a backup of the same model (restore.js), by Pocket Pad FM-1 1.2.0 or later.
import * as C from "./core.js";
import * as U from "./update.js";
import * as R from "./restore.js";
import { PresetLink } from "./presets.js";
import { t, setLang, lang } from "./i18n.js";

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let midi = null, fw = null, meta = null, busy = false, again = false;
let last = ["ready"];                                   // the message shown, as [key, vars, kind], shown again in another language
let backup = null, restoreBin = null;                   // the chosen backup (restore.js openBackup), the restore installer
let rLast = ["", {}, ""];                               // the restore card's message, as `last`

/** -1, 0, 1 as a is older, the same or newer than b ("1.2.3"). */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  return 0;
}

function say(key, vars = {}, kind = "") {
  last = [key, vars, kind];
  const m = $("#msg");
  m.innerHTML = t(key, vars);
  m.className = "msg " + kind;
}
function bar(f) {
  const b = $("#bar");
  b.hidden = f === null;
  if (f !== null) b.value = 100 * f;
}
function rsay(key, vars = {}, kind = "") {
  rLast = [key, vars, kind];
  const m = $("#r-msg");
  m.innerHTML = key ? t(key, vars) : "";
  m.className = "msg " + kind;
}
function rbar(f) {
  const b = $("#r-bar");
  b.hidden = f === null;
  if (f !== null) b.value = 100 * f;
}
/** A RestoreError (or another error) as a text in the page's language. */
function why(e) {
  if (!(e instanceof R.RestoreError)) return e.message;
  const key = typeof e.code === "number" ? "rs" + e.code : "rs" + e.code[0].toUpperCase() + e.code.slice(1);
  return t(key, { v: meta?.app.version || "" }) === key ? e.message : t(key, { v: meta?.app.version || "" });
}
function render() {
  $("#b-restore").disabled = busy || !backup || !restoreBin || !$("#r-agree").checked || !$("#r-risk").checked;
  $("#b-backup").disabled = busy;
  $("#r-file-name").textContent = backup ? backup.name : t("rsNoFile");
  $("#b-install").disabled = busy || !fw;
  $("#b-install").textContent = t(again ? "installAgain" : "install", { v: meta?.app.version || "" });
  $("#version").textContent = meta ? t("version", { v: meta.app.version, built: meta.app.built.slice(0, 10) }) : t("loading");
}

async function waitFor(f, ms) {
  for (const end = Date.now() + ms; ;) {
    const r = await f().catch(() => null);
    if (r || Date.now() > end) return r;
    await sleep(400);
  }
}

/** The Pocket's MIDI link and what its firmware says, once it is back. */
async function running(ms) {
  return waitFor(async () => {
    const ports = PresetLink.ports(midi);
    if (!ports) return null;
    const link = new PresetLink(...ports), about = await U.info(link, 800);
    if (about) return { link, about };
    link.close();
    return null;
  }, ms);
}

async function access() {
  if (!midi) {
    try { midi = await navigator.requestMIDIAccess({ sysex: true }); } catch { return null; }
  }
  return midi;
}

async function install() {
  bar(null);
  say("looking");
  if (!(await access())) return say("noMidi", {}, "bad");
  const ports = PresetLink.ports(midi);
  if (!ports) {
    if (await C.findFactory(midi)) return say("factory", {}, "warn");
    return say("none", {}, "bad");
  }
  const link = new PresetLink(...ports);
  try {
    const about = await U.info(link);
    if (!about) return say("old", {}, "warn");
    const v = meta.app.version, order = compareVersions(about.version, v);
    if (!again && order >= 0) {
      again = true;
      return say(order ? "newer" : "current", { v: about.version, ours: v }, order ? "warn" : "good");
    }
    say("sending", { from: about.version, v, pct: 0 });
    bar(0);
    await U.install(link, fw, (f) => { bar(f); say("sending", { from: about.version, v, pct: Math.round(100 * f) }); });
  } catch (e) {
    bar(null);
    return say("failed", { why: e instanceof U.UpdateError ? t("r" + e.code) : e.message }, "bad");
  } finally {
    link.close();
  }
  bar(null);
  say("restarting");
  await sleep(1500);
  const back = await running(20000);
  again = false;
  if (!back) return say("notBack", {}, "bad");
  back.link.close();
  if (back.about.version !== meta.app.version || back.about.last !== 1) return say("odd", { v: back.about.version }, "bad");
  say("done", { v: back.about.version }, "good");
}

/** The factory firmware back: checked, sent, handed over; then read back through the factory firmware. */
async function restore() {
  rbar(null);
  rsay("rsLooking");
  if (!(await access())) return rsay("noMidi", {}, "bad");
  const ports = PresetLink.ports(midi);
  if (!ports) {
    if (await C.findFactory(midi)) return rsay("rsAlready", {}, "good");
    return rsay("rsNone", {}, "bad");
  }
  const link = new PresetLink(...ports);
  try {
    if (!(await U.info(link))) return rsay("rsFailed", { why: t("rsOld", { v: meta.app.version }) }, "bad");
    rsay("rsSending", { pct: 0 });
    rbar(0);
    await R.restore(link, backup, restoreBin, (f) => { rbar(f); rsay("rsSending", { pct: Math.round(100 * f) }); });
  } catch (e) {
    rbar(null);
    return rsay("rsFailed", { why: why(e) }, "bad");
  } finally {
    link.close();
  }
  rbar(null);
  rsay("rsInstalling");
  await sleep(3000);
  const f = await waitFor(() => C.findFactory(midi), 60000);
  if (!f) return rsay("rsNotBack", {}, "bad");
  try {
    const differ = await R.verify(f.link, backup.view, (p) => { rbar(p); rsay("rsVerifying", { pct: Math.round(100 * p) }); });
    rbar(null);
    if (differ.length) return rsay("rsDiffer", { n: differ.length }, "bad");
    rsay("rsDone", {}, "good");
  } finally {
    f.link.close();
  }
}

async function load() {
  meta = await (await fetch("../firmware/firmware.json", { cache: "no-store" })).json();
  const r = await fetch("../firmware/" + meta.app.file, { cache: "no-store" });
  const b = new Uint8Array(await r.arrayBuffer());
  if (!r.ok || (await C.sha256(b)) !== meta.app.sha256) throw new Error("firmware");
  fw = b;
  if (!meta.restore) return;
  const q = await fetch("../firmware/" + meta.restore.file, { cache: "no-store" });
  const rb = new Uint8Array(await q.arrayBuffer());
  if (q.ok && (await C.sha256(rb)) === meta.restore.sha256 && R.tagged(rb)) restoreBin = rb;
}

function translate() {
  document.documentElement.lang = lang();
  document.querySelectorAll("[data-t]").forEach((e) => { e.innerHTML = t(e.dataset.t); });
  document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang())));
  say(...last);
  rsay(...rLast);
  render();
}

$("#b-install").onclick = async () => {
  if (busy) return;
  busy = true;
  render();
  const guard = (e) => { e.preventDefault(); e.returnValue = ""; };
  window.addEventListener("beforeunload", guard);
  try { await install(); } catch (e) { console.error(e); say("failed", { why: e.message }, "bad"); }
  window.removeEventListener("beforeunload", guard);
  busy = false;
  render();
};
$("#b-backup").onclick = () => $("#r-file").click();
$("#r-file").onchange = async () => {
  const file = $("#r-file").files[0];
  $("#r-file").value = "";
  if (!file || busy) return;
  backup = null;
  render();
  rsay("rsChecking");
  try {
    backup = await R.openBackup(new Uint8Array(await file.arrayBuffer()));
    backup.name = file.name;
    rsay("rsPicked", { name: file.name, v: backup.version }, "good");
  } catch (e) {
    rsay("rsFailed", { why: why(e) }, "bad");
  }
  render();
};
$("#r-agree").onchange = $("#r-risk").onchange = render;
$("#b-restore").onclick = async () => {
  if (busy) return;
  busy = true;
  render();
  const guard = (e) => { e.preventDefault(); e.returnValue = ""; };
  window.addEventListener("beforeunload", guard);
  try { await restore(); } catch (e) { console.error(e); rsay("rsFailed", { why: e.message }, "bad"); }
  window.removeEventListener("beforeunload", guard);
  busy = false;
  render();
};
document.querySelectorAll("[data-lang]").forEach((b) => { b.onclick = () => { setLang(b.dataset.lang); translate(); }; });

translate();
if (!window.isSecureContext || !("requestMIDIAccess" in navigator)) {
  $("#browser").hidden = false;
  $("#browser").dataset.t = window.isSecureContext ? "browser" : "https";
  translate();
  $("#b-install").hidden = true;
}
load().then(() => { if (!restoreBin) rsay("rsNoInstaller", {}, "warn"); render(); }, () => { say("noFiles", {}, "bad"); render(); });
