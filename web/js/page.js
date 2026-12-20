// SPDX-License-Identifier: MIT
// The flash page. Three states of the pad, found by connect():
//   factory  M-VAVE's firmware: backup and install over Web MIDI (core.js), a power cycle, then as "boot"
//   open     a firmware on the open bootloader: the 1200-baud touch (Web Serial) restarts it as "boot"
//   boot     the open bootloader: backup and flashing over WebUSB DFU (vendor/smcpad.js)
import * as C from "./core.js";

const SMCPAD = window.SMCPAD, { InstallError } = C;
const $ = (s, root = document) => root.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cards = { connect: $("#connect"), backup: $("#backup"), flash: $("#flash") };
const VID = 0x1209, DFU_PID = 2;
const NO_DFU = "Nothing was picked.";

let midi = null, mode = null, factory = null;           // factory: { link, name } while that firmware answers
let backup = null;                                      // { view, name }: this session's saved backup of the factory flash
let fw = null, boot = null, install = null, busy = false;

// ------------------------------------------------------------------------------ the page

function msg(card, text, kind = "") {
  const m = $(".msg", cards[card]);
  m.textContent = text;
  m.className = "msg " + kind;
}
function bar(card, pct) {
  const b = $("progress", cards[card]);
  if (!b) return;
  b.hidden = pct === null;
  if (pct !== null) b.value = pct;
}
function render() {
  const fac = mode === "factory";
  cards.backup.dataset.state = mode ? "on" : "off";
  cards.flash.dataset.state = mode && (!fac || backup) ? "on" : "off";
  $("#backup-text").textContent = fac
    ? "Saves the whole flash: the factory firmware and this Pocket's own calibration. The factory firmware can be put back later only from a backup, and it cannot be downloaded anywhere: keep this file, in more than one place. This takes a minute or two and changes nothing on the Pocket."
    : "Optional. Saves the whole flash as it is now: the open bootloader, its firmware and this Pocket's calibration. This is not a copy of the factory firmware.";
  $("#factory-only").hidden = !fac;
  $("#b-connect").disabled = $("#b-boot").disabled = busy;
  $("#b-backup").disabled = $("#b-file").disabled = $("#agree").disabled = $("#risk").disabled = busy;
  $("#b-flash").disabled = busy || !fw || (fac && (!$("#agree").checked || !$("#risk").checked || !boot || !install));
  $("#b-flash").textContent = fac ? "Replace the factory firmware" : "Flash";
}
const guard = (e) => { e.preventDefault(); e.returnValue = ""; };

/** One job at a time; its errors go to its card. */
async function run(card, job) {
  if (busy) return;
  busy = true;
  window.addEventListener("beforeunload", guard);
  render();
  try {
    await job();
  } catch (e) {
    if (e.name === "NotFoundError") msg(card, NO_DFU + " Press the button again.", "bad");
    else if (e.name === "AbortError") msg(card, "Cancelled.");
    else msg(card, e instanceof InstallError ? e.message : `Something went wrong: ${e.message}`, "bad");
    if (!(e instanceof InstallError)) console.error(e);
  }
  $(".next", cards[card])?.setAttribute("hidden", "");
  bar(card, null);
  busy = false;
  window.removeEventListener("beforeunload", guard);
  render();
}

/** The browser opens its pickers only right after a click: ask for one. */
function click(card, text, label) {
  const b = $(".next", cards[card]);
  msg(card, text);
  b.textContent = label;
  b.hidden = false;
  return new Promise((resolve) => { b.onclick = () => { b.hidden = true; b.onclick = null; resolve(); }; });
}

// ------------------------------------------------------------------------------ the bootloader

// The USB ID is a shared test ID, which FM-1 firmwares use too: the name decides.
const isPocketDfu = (d) => d.vendorId === VID && d.productId === DFU_PID && /SMC-PAD/i.test(d.productName || "");
const granted = async () => (await navigator.usb.getDevices()).find(isPocketDfu) || null;

async function pickDfu() {
  const d = await navigator.usb.requestDevice({ filters: [{ vendorId: VID, productId: DFU_PID }] });
  if (!isPocketDfu(d)) throw new InstallError("model", `That is not a Pocket (${d.productName || "no name"}). Nothing was written.`);
  return d;
}

async function waitFor(f, ms) {
  for (const end = Date.now() + ms; ;) {
    const r = await f();
    if (r || Date.now() > end) return r;
    await sleep(250);
  }
}

/** The pad in its bootloader, from whatever it is doing now. */
async function toBootloader(card) {
  let d = await granted();
  if (d) return d;
  if (mode === "open") {
    let ports = await navigator.serial.getPorts();
    ports = ports.filter((p) => p.getInfo().usbVendorId === VID);
    let port = ports.length === 1 ? ports[0] : null;
    if (!port) {
      if (!navigator.userActivation?.isActive) await click(card, "Choose the Pocket's serial port, so that the page can restart it in update mode.", "Choose the port");
      port = await navigator.serial.requestPort({ filters: [{ usbVendorId: VID, usbProductId: 1 }, { usbVendorId: VID, usbProductId: 3 }] });
    }
    msg(card, "Restarting the Pocket in update mode…");
    try {
      await SMCPAD.touch1200(port);
    } catch (e) {
      if (e.name === "InvalidStateError" || e.name === "NetworkError") throw new InstallError("serial", "The Pocket's serial port is in use or did not open. Close other programs that use it and try again.");
      throw e;
    }
    mode = "boot";
    if ((d = await waitFor(granted, 4000))) return d;
  }
  await click(card, "The Pocket is in update mode. Choose “SMC-PAD bootloader” in the list.", "Choose the Pocket");
  return pickDfu();
}

async function withDfu(device, job) {
  const dfu = new SMCPAD.Dfu(device);
  try {
    await dfu.open();
    return await job(dfu);
  } finally {
    await dfu.close();
  }
}

// ------------------------------------------------------------------------------ 1. connect

async function connect() {
  msg("connect", "Looking for the Pocket…");
  $("#b-boot").hidden = true;
  mode = null;
  if (factory) factory.link.close();
  factory = null;
  render();
  if (!midi) {
    try {
      midi = await navigator.requestMIDIAccess({ sysex: true });
    } catch {
      throw new InstallError("midi", "The browser refused access to MIDI devices. Allow it in this site's settings, then reload the page.");
    }
  }
  if (await granted()) mode = "boot";
  else if ((factory = await C.findFactory(midi))) mode = "factory";
  else if (C.openPort(midi)) mode = "open";
  else {
    $("#b-boot").hidden = false;
    throw new InstallError("none", "No Pocket found. Check that it is switched on, that the cable carries data, and that no other program is using it. If its pads are dark after a flash, it may be waiting in update mode.");
  }
  found();
}

function found() {
  msg("connect", { factory: `Found: ${factory?.name}, the factory firmware.`, open: "Found: a Pocket with the open bootloader.",
    boot: "Found: a Pocket in update mode." }[mode], "good");
  msg("backup", mode === "factory" && backup ? `Saved and checked: ${backup.name}` : "", "good");
  msg("flash", "");
}

// ------------------------------------------------------------------------------ 2. back up

/** Save, then read the file again: a backup that was not checked is not one. */
async function save(handle, name, bytes) {
  if (handle) {
    const w = await handle.createWritable();
    await w.write(bytes);
    await w.close();
    const back = new Uint8Array(await (await handle.getFile()).arrayBuffer());
    if ((await C.sha256(back)) !== (await C.sha256(bytes))) throw new InstallError("save", "The saved file does not read back correctly. Save it somewhere else.");
    return handle.name;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  await click("backup", `Check that ${name} (about ${Math.ceil(bytes.length / 1024)} KB) is in your downloads folder.`, "It is there");
  return name;
}

async function makeBackup() {
  const fac = mode === "factory", version = fac ? factory.name : "SMC-PAD Pocket open firmware";
  const name = C.backupName(version);
  const handle = window.showSaveFilePicker
    ? await window.showSaveFilePicker({ suggestedName: name, types: [{ description: "Pocket backup", accept: { "application/zip": [".zip"] } }] }) : null;
  try {
    bar("backup", 0);
    let data, what;
    if (fac) {
      msg("backup", "Reading the flash twice…");
      const view = await C.readFactory(factory.link, (p) => bar("backup", p));
      const { vm } = C.checkFactory(view);
      data = { version, view, raw: C.viewToRaw(view, vm) };
    } else {
      const began = mode, dev = await toBootloader("backup");
      msg("backup", "Reading the flash twice…");
      const raw = await withDfu(dev, async (dfu) => {
        const pass = async (n) => {
          await dfu.abort();
          const r = await dfu.upload(1, C.FLASH_SIZE, (got) => bar("backup", 50 * (n + got / C.FLASH_SIZE)));
          await dfu.abort();
          return r;
        };
        const one = await pass(0), two = await pass(1);
        if (!C.same(one, two)) throw new InstallError("backup", "The two readings of the flash differ, so this is not a good backup. Try again.");
        if (began === "open") await dfu.detach();       // back to its firmware
        return one;
      });
      C.checkOpen(raw);
      data = { version, raw };
      what = began === "open" && (await waitFor(() => C.openPort(midi), 8000)) ? "open" : mode;
    }
    const saved = await save(handle, name, await C.packBackup(data));
    if (fac) backup = { view: data.view, name: saved };
    else mode = what;
    msg("backup", `Saved and checked: ${saved}` + (fac ? ". Copy it to a second place as well." : ""), "good");
  } catch (e) {
    await handle?.remove?.().catch(() => {});           // no half a backup under that name
    throw e;
  }
}

// ------------------------------------------------------------------------------ 3. flash

async function flash() {
  let dev;
  const app = fw.bytes;
  if (mode === "factory") {
    bar("flash", 0);
    await C.installBootloader(factory.link, backup.view, { boot, install }, (k, pct) => {
      if (k === "write") bar("flash", pct);
      msg("flash", { check: "Comparing the Pocket with the backup…", write: "Writing the installer…", verify: "Reading it back…",
        sector0: "Last step. Do not touch the Pocket…" }[k]);
    });
    bar("flash", null);
    factory.link.close();
    factory = null;
    mode = "boot";
    $("#factory-only").hidden = true;
    await click("flash", "Now switch the Pocket off, unplug it, switch it on, and plug it in again. Its pads stay dark. Wait 10 seconds, then press the button and choose " +
      "“SMC-PAD bootloader”. If the list is empty, wait a little and try again.", "Choose the Pocket");
    for (;;) {
      try { dev = (await granted()) || (await pickDfu()); break; } catch (e) {
        if (e.name !== "NotFoundError") throw e;
        await click("flash", "Nothing was picked. The Pocket must be switched on and plugged in, with dark pads.", "Choose the Pocket");
      }
    }
  } else dev = await toBootloader("flash");

  bar("flash", 0);
  msg("flash", "Writing the firmware…");
  await withDfu(dev, (dfu) => dfu.download(0, app, {
    block: (n, all) => bar("flash", (100 * n) / all),
    manifest: () => msg("flash", "The Pocket is checking it…"),
  }));
  bar("flash", null);
  msg("flash", "Starting…");
  const up = await waitFor(() => C.openPort(midi), 10000);
  mode = up ? "open" : "boot";
  msg("flash", up ? "Done. The Pocket is running the new firmware." : "The firmware was written and checked, but the Pocket has not come back as a MIDI device. Switch it off, unplug it, and switch it on again.",
    up ? "good" : "");
  $("#done").hidden = fw.own;
}

// ------------------------------------------------------------------------------ the files

async function load() {
  const meta = await (await fetch("firmware/firmware.json", { cache: "no-store" })).json();
  const get = async (key) => {
    const r = await fetch(`firmware/${meta[key].file}`, { cache: "no-store" });
    const b = new Uint8Array(await r.arrayBuffer());
    if (!r.ok || (await C.sha256(b)) !== meta[key].sha256) throw new Error(`${meta[key].file} did not load correctly. Reload the page.`);
    return b;
  };
  [boot, install] = [await get("boot"), await get("install")];
  if (!fw) use(await get("app"), meta.app.file, false, `Pocket Pad FM-1, built ${meta.app.built}`);
}

function use(bytes, file, own, label = file) {
  const v = SMCPAD.validateAppArea(bytes, file);
  if (!v.ok) throw new Error(`${file} is not a firmware for the Pocket's open bootloader: ${v.reason}.`);
  fw = { bytes: bytes.subarray(0, v.size), own };
  $("#fw").textContent = label;
}

$("#b-connect").onclick = () => run("connect", connect);
$("#b-boot").onclick = () => run("connect", async () => { await pickDfu(); mode = "boot"; $("#b-boot").hidden = true; found(); });
$("#b-backup").onclick = () => run("backup", makeBackup);
$("#b-flash").onclick = () => run("flash", flash);
$("#agree").onchange = $("#risk").onchange = render;
$("#b-file").onclick = () => $("#file").click();
$("#file").onchange = async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try { use(new Uint8Array(await f.arrayBuffer()), f.name, true); msg("flash", ""); } catch (err) { msg("flash", err.message, "bad"); }
  render();
};

const missing = [["requestMIDIAccess", "Web MIDI"], ["usb", "WebUSB"], ["serial", "Web Serial"]].filter(([k]) => !(k in navigator)).map(([, n]) => n);
if (!window.isSecureContext || missing.length) {
  const b = $("#browser");
  b.hidden = false;
  b.textContent = window.isSecureContext ? `This browser cannot reach the Pocket (no ${missing.join(", ")}). Open this page in Chrome or Edge on a computer.`
    : "Open this page over https or from localhost: the browser blocks USB and MIDI otherwise.";
  $("#b-connect").hidden = true;
}
render();
load().then(render, (e) => {
  $("#fw").textContent = "not available";
  $("#browser").hidden = false;
  $("#browser").textContent = `The firmware files are missing, so only backups work: ${e.message}`;
});
