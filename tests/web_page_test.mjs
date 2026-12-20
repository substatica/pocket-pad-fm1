// The flash page and the preset editor in a real Chrome or Edge (headless), with real clicks, against the simulated Pocket:
//   node tests/web_page_test.mjs [folder for screenshots]      (CHROME=path when it is not found)
// The browser's pickers are stood in for, and refuse without a recent click, as the real ones do.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url)), shots = process.argv[2];
const chrome = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => p && fs.existsSync(p));
if (!chrome) { console.log("skipped: no Chrome or Edge"); process.exit(0); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = http.createServer((q, s) => {
  const p = path.normalize(path.join(root, decodeURIComponent(q.url.split("?")[0])));
  const ok = ["web", "tests"].some((d) => p.startsWith(path.join(root, d) + path.sep)) && fs.existsSync(p);
  s.writeHead(ok ? 200 : 404, { "content-type": { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json" }[path.extname(p)] || "application/octet-stream" });
  s.end(ok ? fs.readFileSync(p) : "");
}).listen(0, "127.0.0.1");
await new Promise((r) => server.on("listening", r));
const url = `http://localhost:${server.address().port}/web/`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pocket-page-"));
const proc = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
const portFile = path.join(dir, "DevToolsActivePort");
while (!fs.existsSync(portFile) || !fs.readFileSync(portFile, "utf8").includes("\n")) await sleep(100);
const port = fs.readFileSync(portFile, "utf8").split("\n")[0];

/** What runs in the page before its own scripts. `mode`: how the simulated Pocket starts. */
const stub = (mode) => `(() => {
  const active = (what) => { if (!navigator.userActivation.isActive) throw new DOMException(what + " without a click", "SecurityError"); };
  const pad = import("/tests/web_sim.js").then(async (S) => {
    const p = new S.FakePocket(${JSON.stringify(mode)} === "donner" ? { model: S.MODELS.donner } : {});
    if (!["factory", "donner"].includes(${JSON.stringify(mode)})) {
      const C = await import("/web/js/core.js"), bin = async (f) => new Uint8Array(await (await fetch("/web/firmware/" + f)).arrayBuffer());
      const { link } = await C.findFactory(p.midiAccess()), view = S.fakeFactory();
      await C.installBootloader(link, view, { boot: await bin("boot.bin"), install: await bin("install.bin") });
      p.powerCycle();
      if (${JSON.stringify(mode)} === "open") {
        const V = await import("/web/vendor/pocketinstall.js");
        p.raw.set(V.sfcEncryptAt(S.fakeApp(), 0x9000), 0x9000); p.powerCycle();
      }
    }
    window.__ready = true;
    return window.__pad = p;
  });
  const lazy = (get, names) => Object.fromEntries(names.map((n) => [n, async (...a) => { if (n.startsWith("request")) active(n); return get(await pad)[n](...a); }]));
  const def = (k, v) => Object.defineProperty(navigator, k, { value: v, configurable: true });
  def("requestMIDIAccess", async () => (await pad).midiAccess());
  def("usb", lazy((p) => (p.__usb ??= p.usb()), ["getDevices", "requestDevice"]));
  def("serial", lazy((p) => p.serial(), ["getPorts", "requestPort"]));
  window.__files = {};
  window.showSaveFilePicker = async ({ suggestedName: n }) => { active("save"); return { name: n,
    createWritable: async () => { let d; return { write: async (b) => { d = b.slice(); }, close: async () => { window.__files[n] = window.__spoil ? d.slice(1) : d; } }; },
    getFile: async () => new Blob([window.__files[n]]), remove: async () => { delete window.__files[n]; } }; };
})()`;

/** The same for the preset editor: a Pocket with Pocket Pad FM-1's presets (presets_test.mjs has the real code's side). */
const presetStub = `(() => {
  const NAME = "SMC-PAD Pocket MIDI", ins = new Set(), state = new Set();
  const pad = window.__pad = { current: 2, menu: 0, menu2: 0, saver: [0, 8], shown: [], intro: 1, intros: [], colors: [127, 0, 0, 127, 90, 0, 0, 127, 0, 0, 40, 127], old: false, there: true, log: [], presets: [0, 1, 2, 3].map((n) => [n, 1, 1, 127, ...Array.from({ length: 16 }, (_, i) => 36 + i)]),
    in: (...b) => ins.forEach((f) => f({ data: Uint8Array.from(b) })), plug(on) { pad.there = on; state.forEach((f) => f({})); } };
  const input = { name: NAME, state: "connected", addEventListener: (_, f) => ins.add(f), removeEventListener: (_, f) => ins.delete(f) };
  const output = { name: NAME, state: "connected", send(m) {
    if (pad.old || !pad.there) return;
    const [c, n, ...p] = m.slice(4, -1), say = (...b) => setTimeout(() => pad.in(0xf0, 0x7d, 0x50, 0x50, ...b, 0xf7), 5);
    pad.log.push(c);
    if (c === 1) say(0x41, 7, pad.current, pad.menu, ...pad.saver, ...pad.colors, ...pad.presets.flat(), pad.menu2, pad.intro);
    if (c === 10) { pad.intro = n; say(0x4a, n, 1); }
    if (c === 11) { pad.intros.push(n); say(0x4b, n, 1); }
    if (c === 2) { pad.presets[n] = p; say(0x42, n, 1); }
    if (c === 8) { pad.saver = [n, ...p]; say(0x48, n, 1); }
    if (c === 9) { pad.shown.push(n); say(0x49, n, 1); }
    if (c === 5) { pad.colors = m.slice(5, -1); say(0x45, 1); }
    if (c === 4) { pad.menu = n; pad.menu2 = p[0] || 0; say(0x44, n, 1); }
    if (c === 3) { pad.current = n; say(0x43, n, 1); }
  } };
  const access = { addEventListener: (_, f) => state.add(f), get inputs() { return new Map(pad.there ? [[1, input]] : []); },
    get outputs() { return new Map(pad.there ? [[1, output]] : []); } };
  Object.defineProperty(navigator, "requestMIDIAccess", { value: async () => access, configurable: true });
  window.__ready = true;
})()`;

async function open(mode, { width = 900, height = 1150, dark = false, page: file } = {}) {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const wait = new Map(), errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { wait.get(d.id)(d); wait.delete(d.id); }
    if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push(d.params.args.map((a) => a.description || a.value).join(" "));
    if (d.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true });
  };
  const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (e) => {
    const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "page error");
    return r.result.result.value;
  };
  await send("Page.enable"); await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: mode === "presets" ? presetStub : stub(mode) });
  await send("Page.navigate", { url: url + (file || (mode === "presets" ? "presets.html" : "index.html")) });
  const page = {
    js, errors,
    async until(e, ms = 60000) {
      for (const end = Date.now() + ms; ;) {
        if (await js(`!!(${e})`)) return;
        if (Date.now() > end) throw new Error(`timed out: ${e}\n${await js("document.querySelector('main').innerText")}\n${errors.join("\n")}`);
        await sleep(100);
      }
    },
    msg: (card) => js(`document.querySelector("#${card} .msg").textContent`),
    async upload(sel, file) {                           // what the file picker would hand the page
      const { result: { root } } = await send("DOM.getDocument");
      const { result: { nodeId } } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: sel });
      await send("DOM.setFileInputFiles", { nodeId, files: [file] });
    },
    async click(sel) {
      await page.until(`(e => e.getBoundingClientRect().width && !e.disabled)(document.querySelector(${JSON.stringify(sel)}))`, 3000).catch(() => {});
      const p = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect();
        return { x: r.x + Math.min(r.width / 2, 12), y: r.y + r.height / 2, ok: r.width > 0 && !e.disabled }; })()`);
      assert.ok(p.ok, `${sel} cannot be clicked`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: 1 });
    },
    async shot(name) {
      if (!shots) return;
      const h = await js("document.documentElement.scrollHeight");
      const r = await send("Page.captureScreenshot", { captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: h, scale: 1 } });
      fs.writeFileSync(path.join(shots, name + ".png"), Buffer.from(r.result.data, "base64"));
    },
    close: () => send("Page.close"),
  };
  await page.until(file?.startsWith("manual") ? "document.querySelector('[data-t=mIntro]')?.textContent.length > 0"
    : file ? "window.__ready && document.querySelector('#b-install') && !document.querySelector('#b-install').disabled"
    : mode === "presets" ? "window.__ready && document.querySelectorAll('.pads input').length === 16"
    : "window.__ready && document.querySelector('#fw')?.textContent.startsWith('Pocket Pad FM-1')");
  return page;
}

const next = (card) => `#${card} .next`;
async function factory(mode, found, pics) {
    const p = await open(mode);
    if (pics) await p.shot("1-start");
    await p.click("#b-connect");
    await p.until("document.querySelector('#connect .msg').classList.contains('good')");
    assert.match(await p.msg("connect"), found);
    assert.equal(await p.js("document.querySelector('#flash').dataset.state"), "off");
    await p.click("#b-backup");
    await p.until("document.querySelector('#backup .msg').classList.contains('good')", 120000);
    assert.equal(await p.js("Object.values(__files)[0].length > 1048576"), true);
    assert.equal(await p.js("__pad.log.every(([c]) => c === 0x11 || c === 0x23)"), true, "the backup only reads");
    assert.equal(await p.js("document.querySelector('#b-flash').disabled"), true);
    await p.click("#agree");
    assert.equal(await p.js("document.querySelector('#b-flash').disabled"), true, "both boxes");
    await p.click("#risk");
    if (pics) await p.shot("2-backed-up");
    await p.click("#b-flash");
    await p.until(`!document.querySelector("${next("flash")}").hidden`);
    if (pics) await p.shot("3-power-cycle");
    await sleep(5500);                                  // past the click's time, as a person would be
    await p.click(next("flash"));                       // too early: the Pocket is not there yet
    await p.until(`document.querySelector("#flash .msg").textContent.startsWith("Nothing") && !document.querySelector("${next("flash")}").hidden`);
    await p.js("__pad.powerCycle()");
    assert.equal(await p.js("__pad.mode"), "boot");
    await p.click(next("flash"));
    await p.until("document.querySelector('#flash .msg').classList.contains('good')");
    assert.equal(await p.js("__pad.mode"), "open");
    if (pics) await p.shot("4-done");
    assert.deepEqual(p.errors, []);
    await p.close();
}
const tests = {
  async "factory: no flashing without a backup and a tick; then all the way to Pocket Pad FM-1"() {
    await factory("factory", /SMC-PAD Pocket_004, the factory firmware/, true);
  },
  async "factory Donner Starrypad Mini: the same, all the way"() {
    await factory("donner", /STARRYPAD MINI_010, the factory firmware/, false);
  },
  async "open firmware: backup returns it to its firmware, then a flash, in a narrow dark window"() {
    const p = await open("open", { width: 375, height: 800, dark: true });
    await p.click("#b-connect");
    await p.until("document.querySelector('#connect .msg').classList.contains('good')");
    await p.click("#b-backup");
    await p.until(`!document.querySelector("${next("backup")}").hidden || document.querySelector('#backup .msg').className.length > 4`);
    for (let i = 0; i < 2 && !(await p.js("document.querySelector('#backup .msg').classList.contains('good')")); i++) {
      await p.until(`!document.querySelector("${next("backup")}").hidden || document.querySelector('#backup .msg').classList.contains('good')`);
      if (await p.js(`!document.querySelector("${next("backup")}").hidden`)) await p.click(next("backup"));
      await sleep(300);
    }
    await p.until("document.querySelector('#backup .msg').classList.contains('good')");
    assert.equal(await p.js("__pad.mode"), "open");
    await p.click("#b-flash");
    await p.until("document.querySelector('#flash .msg').classList.contains('good')");
    assert.equal(await p.js("document.documentElement.scrollWidth <= innerWidth"), true, "no sideways scrolling");
    await p.shot("5-open-narrow-dark");
    assert.deepEqual(p.errors, []);
    await p.close();
  },
  async "waiting in update mode, not yet permitted: found by hand"() {
    const p = await open("boot");
    await p.click("#b-connect");
    await p.until("!document.querySelector('#b-boot').hidden");
    await p.click("#b-boot");
    await p.until("document.querySelector('#flash').dataset.state === 'on'");
    await p.click("#b-flash");
    await p.until("document.querySelector('#flash .msg').classList.contains('good')");
    assert.deepEqual(p.errors, []);
    await p.close();
  },
  async "a backup file that does not read back is refused, and its file removed"() {
    const p = await open("factory");
    await p.js("window.__spoil = true");
    await p.click("#b-connect");
    await p.until("document.querySelector('#connect .msg').classList.contains('good')");
    await p.click("#b-backup");
    await p.until("document.querySelector('#backup .msg').classList.contains('bad')", 120000);
    assert.equal(await p.js("Object.keys(__files).length"), 0);
    assert.equal(await p.js("document.querySelector('#flash').dataset.state"), "off");
    await p.close();
  },
  async "presets: read, edit, save, switch, fill, unplug and go on"() {
    const p = await open("presets", { height: 1000 });
    const set = (sel, v) => p.js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(String(v))};
      e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    const idle = () => p.until("!document.querySelector('#tabs button').disabled");
    const tab = (n) => `#tabs button:nth-child(${n})`, pressed = () => p.js("[...document.querySelectorAll('#tabs button')].findIndex((b) => b.ariaPressed === 'true')");
    await p.click("#b-connect");
    await p.until("!document.querySelector('#editor').hidden");
    await idle();
    assert.equal(await pressed(), 2, "the Pocket's own current preset is open");
    assert.equal(await p.js("document.querySelector('#channel').value"), "2");
    assert.equal(await p.js("document.querySelector('.pads label').textContent"), "Pad 13C3");
    await p.js("__pad.in(0x92, 36, 100)");
    assert.equal(await p.js("document.querySelector('.hit').textContent"), "Pad 1C2");
    await p.js("__pad.in(0x82, 36, 0)");
    assert.equal(await p.js("document.querySelector('.hit')"), null);
    await p.shot("6-presets");

    await set("#channel", 9);
    await set("#velMin", 100); await set("#velMax", 50);                     // the wrong way round: not saved
    await p.click("#b-save"); await sleep(300); await idle();
    assert.deepEqual(await p.js("__pad.log"), [1]);
    await set("#velMin", 50);                                                // and put right
    await set("#from", 60); await set("#scale", "Minor pentatonic");
    await p.click("#b-fill");
    await p.click(tab(1)); await p.until("__pad.current === 0"); await idle();
    assert.match(await p.js(`document.querySelector("${tab(3)}").textContent`), /Channel 10, not saved/);
    await p.shot("7-presets-edited");
    await p.js("__pad.plug(false)");
    await p.until("!document.querySelector('#connect').hidden");
    assert.match(await p.msg("connect"), /your changes are still here/);
    assert.equal(await p.js("document.querySelector('#b-save').disabled"), true);
    await p.js("__pad.plug(true)");
    await p.click("#b-connect"); await p.until("document.querySelector('#connect').hidden"); await idle();
    await p.click("#b-save"); await p.until("document.querySelector('#editor .msg').textContent === 'Saved to the Pocket.'");
    assert.deepEqual(await p.js("__pad.presets[2]"), [9, 1, 50, 50, 60, 63, 65, 67, 70, 72, 75, 77, 79, 82, 84, 87, 89, 91, 94, 96]);
    assert.deepEqual(await p.js("__pad.log.filter((c) => c === 2)"), [2], "only the changed preset was written");

    await p.click(tab(3)); await p.until("__pad.current === 2"); await idle();
    await p.click("#b-default");
    assert.equal(await p.js("document.querySelector('#channel').value"), "2");
    await p.click("#b-undo");
    assert.equal(await p.js("document.querySelector('#channel').value"), "9");
    assert.equal(await p.js("document.querySelector('#delayBox').hidden"), true, "no screen saver at first");
    await set("#saver", 4); await p.until("__pad.shown.length === 1"); await idle();
    await set("#delay", 300);
    await p.click("#b-preview"); await p.until("__pad.shown.length === 2"); await idle();
    assert.deepEqual(await p.js("[__pad.shown, __pad.saver]"), [[4, 4], [0, 8]], "shown, not yet stored");
    await p.shot("10-saver");
    await p.click("#b-save"); await p.until("__pad.saver[0] === 4"); await idle();
    assert.deepEqual(await p.js("__pad.saver"), [4, 20]);
    assert.equal(await p.js("document.querySelector('#intro').value"), "1", "the intro: Sweep, as on the pad");
    await set("#intro", 2); await p.until("__pad.intros.length === 1"); await idle();
    await p.click("#b-intro"); await p.until("__pad.intros.length === 2"); await idle();
    assert.deepEqual(await p.js("[__pad.intros, __pad.intro]"), [[2, 2], 1], "shown, not yet stored");
    await p.click("#b-save"); await p.until("__pad.intro === 2"); await idle();
    await set("#intro", 0); await idle();
    assert.equal(await p.js("document.querySelector('#b-intro').hidden"), true, "Off: nothing to show");
    assert.deepEqual(await p.js("__pad.intros"), [2, 2], "and nothing shown");
    await p.click("#b-undo");
    assert.equal(await p.js("document.querySelector('#intro').value"), "2");
    const palette = () => p.js("document.querySelector('#palettes [aria-pressed=true]')?.textContent || ''");
    assert.equal(await palette(), "Classic");
    await p.click("#palettes button:nth-child(3)");
    assert.equal(await palette(), "Orange");
    await p.click("#b-save"); await p.until("__pad.colors[1] === 48"); await idle();
    await set("#colors label:nth-child(1) input", "#ffffff");
    assert.equal(await palette(), "", "own colours are no palette");
    await p.click("#b-undo");
    assert.equal(await palette(), "Orange");
    const pad16 = "document.querySelectorAll('.pads label')[3]";
    await set("#menu", 1);
    assert.equal(await p.js(`${pad16}.textContent + ${pad16}.querySelector("input").disabled`), "Pad 16Menutrue", "pad 16 is offered first");
    assert.equal(await p.js("document.querySelector('#menuPad2Box').hidden"), true);
    await p.shot("9-menu-pad");
    await p.click("#b-undo");
    assert.equal(await p.js("document.querySelector('#menu').value"), "0");
    assert.equal(await p.js("document.querySelector('#menuPadBox').hidden"), true);
    const menu = (a, b) => p.until(`__pad.menu === ${a} && __pad.menu2 === ${b}`);
    await set("#menu", 1);
    await p.click("#b-save"); await menu(16, 0); await idle();
    await set("#menuPad", 0);
    await p.click("#b-save"); await menu(1, 0); await idle();
    await set("#menu", 2);
    assert.equal(await p.js(`${pad16}.querySelector("input").disabled`), false, "two pads keep their notes");
    assert.match(await p.js("document.querySelector('#menuHelp').textContent"), /Hold pads 13 and 16 together/);
    await p.shot("11-menu-pads");
    await p.click("#b-save"); await menu(13, 16); await idle();
    await set("#menuPad", 15);
    await p.click("#b-save"); await menu(16, 13); await idle();                // the other one's pad: they change places
    await set("#menuPad2", 3);
    await p.click("#b-save"); await menu(16, 4); await idle();
    await p.js("__pad.in(0xf0, 0x7d, 0x50, 0x50, 0x43, 3, 1, 0xf7)");        // chosen on the pads
    assert.equal(await pressed(), 3);
    await set("#menu", 0);
    await p.click("#b-save"); await menu(0, 0); await idle();
    await set("#from", 120);
    await p.click("#b-fill");
    assert.match(await p.msg("editor"), /Start lower/);
    assert.deepEqual(p.errors, []);
    await p.close();
  },
  async "install page: an older Pocket Pad FM-1 is updated over MIDI, and says so after its restart"() {
    const p = await open("open", { page: "install/index.html" });
    const msg = () => p.js("document.querySelector('#msg').textContent"), version = await p.js("fetch('../firmware/firmware.json').then((r) => r.json()).then((m) => m.app.version)");
    assert.match(await p.js("document.querySelector('#b-install').textContent"), new RegExp(`Install ${version}`));
    await p.js(`__pad.fm.version = "0.9.0"; __pad.fm.after = ${JSON.stringify(version)}`);
    const before = await p.js("Array.from(__pad.raw.subarray(0x9000, 0x9100))");
    await p.shot("12-install");
    await p.click("#b-install");
    await p.until("document.querySelector('#msg').textContent.startsWith('Sending')");
    await p.until("document.querySelector('#msg').classList.contains('good')", 60000);
    assert.equal(await msg(), `Done: the pad runs Pocket Pad FM-1 ${version}.`);
    assert.notDeepEqual(await p.js("Array.from(__pad.raw.subarray(0x9000, 0x9100))"), before, "the app area was written");
    assert.equal(await p.js("__pad.areaOk(0x9000, 0x1e08120)"), true);
    assert.equal(await p.js("__pad.log.filter((l) => l[0] === 'update' && l[1] === 0x13).length"), 1);
    await p.shot("13-installed");
    await p.click("#b-install");                                             // now the same: asked first
    await p.until("document.querySelector('#msg').classList.contains('good') && /already/.test(document.querySelector('#msg').textContent)");
    assert.match(await p.js("document.querySelector('#b-install').textContent"), /again/);
    await p.click("[data-lang=ja]");
    assert.match(await msg(), /すでに/);
    assert.match(await p.js("document.querySelector('#b-install').textContent"), /再インストール/);
    assert.equal(await p.js("document.documentElement.lang"), "ja");
    await p.shot("14-install-ja");
    await p.click("[data-lang=en]");
    assert.deepEqual(p.errors, []);
    await p.close();
  },
  async "install page: factory, old firmware, no pad: sent to the flash page, nothing written"() {
    for (const [mode, setup, want] of [["factory", "", /factory firmware/], ["open", "__pad.fm.version = null", /before updates over MIDI/], ["boot", "", /No pad found/]]) {
      const p = await open(mode, { page: "install/index.html", width: 375, height: 800, dark: mode === "open" });
      await p.js("__pad.log.length = 0");                                    // (the setup's own install)
      if (setup) await p.js(setup);
      await p.click("#b-install");
      await p.until("/warn|bad/.test(document.querySelector('#msg').className)", 20000);
      assert.match(await p.js("document.querySelector('#msg').textContent"), want);
      assert.equal(await p.js("document.querySelector('#msg a')?.getAttribute('href')"), "../index.html");
      assert.equal(await p.js("__pad.log.filter((l) => l[0] === 'update' && l[1] !== 0x10).length + __pad.log.filter((l) => l[0] === 0x21 || l[0] === 0x22).length"), 0);
      assert.equal(await p.js("document.documentElement.scrollWidth <= innerWidth"), true, "no sideways scrolling");
      if (mode === "open") await p.shot("15-install-old-narrow-dark");
      assert.deepEqual(p.errors, []);
      await p.close();
    }
  },
  async "install page: the factory firmware put back from the pad's backup, read back byte for byte; the other model's refused"() {
    const S = await import("./web_sim.js"), C = await import("../web/js/core.js");
    const view = S.fakeFactory(), raw = C.viewToRaw(view, 0x26000);
    const zip = path.join(dir, "SMC_PAD_Pocket_004_20261219_1200.zip");
    fs.writeFileSync(zip, await C.packBackup({ version: "SMC-PAD Pocket_004", raw, view }));
    const other = S.fakeFactory({ other: true });                      // the other model's factory firmware
    const otherZip = path.join(dir, "other_model.zip");
    fs.writeFileSync(otherZip, await C.packBackup({ version: "SMC-PAD Pocket_004", raw: C.viewToRaw(other, 0x26000), view: other }));
    const p = await open("open", { page: "install/index.html" });
    const rmsg = () => p.js("document.querySelector('#r-msg').textContent");
    assert.equal(await p.js("document.querySelector('#b-restore').disabled"), true, "nothing chosen yet");
    await p.upload("#r-file", otherZip);
    await p.until("document.querySelector('#r-msg').classList.contains('good')");
    await p.click("#r-agree");
    assert.equal(await p.js("document.querySelector('#b-restore').disabled"), true, "both boxes");
    await p.click("#r-risk");
    await p.click("#b-restore");
    await p.until("document.querySelector('#r-msg').classList.contains('bad')", 20000);
    assert.match(await rmsg(), /other model/);
    assert.equal(await p.js("__pad.log.filter((l) => l[0] === 'restore' && l[1] === 0x16).length"), 1, "refused on its first piece");
    assert.equal(await p.js("__pad.log.filter((l) => l[0] === 'restore' && l[1] === 0x17).length"), 0, "never handed over");
    await p.upload("#r-file", zip);
    await p.until("document.querySelector('#r-msg').classList.contains('good')");
    assert.match(await rmsg(), /SMC_PAD_Pocket_004_20261219_1200\.zip: a backup of SMC-PAD Pocket_004, and it checks out/);
    await p.shot("17-restore-ready");
    await p.click("#b-restore");
    await p.until("/Sending the factory firmware/.test(document.querySelector('#r-msg').textContent)");
    await p.until("document.querySelector('#r-msg').classList.contains('good')", 120000);
    assert.match(await rmsg(), /^Done: the Pocket runs its factory firmware, and the firmware in its flash is the backup.s, byte for byte/);
    assert.equal(await p.js("__pad.mode"), "factory");
    const want = await C.sha256(raw.subarray(0, 0x25000));           // from 0x25000 the factory firmware's settings
    assert.equal(await p.js("import('/web/js/core.js').then((C) => C.sha256(__pad.raw.slice(0, 0x25000)))"), want, "the firmware is the backup's");
    await p.shot("18-restored");
    await p.click("[data-lang=ja]");
    assert.match(await rmsg(), /工場出荷時のファームウェアで動いており/);
    await p.click("[data-lang=en]");
    assert.deepEqual(p.errors, []);
    await p.close();
  },
  async "manual: both languages; every text in both; every link of the new pages leads somewhere"() {
    const p = await open("presets", { page: "manual/index.html" });
    assert.deepEqual(await p.js("import('../js/i18n.js').then((I) => I.KEYS.en.filter((k) => !I.KEYS.ja.includes(k)).concat(I.KEYS.ja.filter((k) => !I.KEYS.en.includes(k))))"), [],
      "English and Japanese have the same texts");
    assert.match(await p.js("document.querySelector('h1').textContent"), /^Pocket Pad FM-1: Manual$/);
    await p.click("[data-lang=ja]");
    assert.match(await p.js("document.querySelector('h1').textContent"), /マニュアル/);
    assert.match(await p.js("document.querySelector('[data-t=mColours]').textContent"), /赤の点滅/);
    await p.shot("16-manual-ja");
    await p.click("[data-lang=en]");
    const links = async () => p.js(`Promise.all([...document.querySelectorAll("a[href]")].filter((a) => a.origin === location.origin)
      .map(async (a) => [a.getAttribute("href"), (await fetch(a.href)).status]))`);
    for (const [href, status] of await links()) assert.equal(status, 200, `manual: ${href}`);
    await p.js("location.href = '../install/index.html'");
    await p.until("document.querySelector('#b-install') && !document.querySelector('#b-install').disabled");
    for (const [href, status] of await links()) assert.equal(status, 200, `install: ${href}`);
    assert.deepEqual(p.errors, []);
    await p.close();
  },
  async "presets: a narrow dark window; a firmware without presets"() {
    const p = await open("presets", { width: 375, height: 800, dark: true });
    await p.js("__pad.old = true");
    await p.click("#b-connect");
    await p.until("document.querySelector('#connect .msg').classList.contains('bad')");
    assert.match(await p.msg("connect"), /did not answer/);
    await p.js("__pad.old = false");
    await p.click("#b-connect");
    await p.until("!document.querySelector('#editor').hidden");
    assert.equal(await p.js("document.documentElement.scrollWidth <= innerWidth"), true, "no sideways scrolling");
    await p.shot("8-presets-narrow-dark");
    assert.deepEqual(p.errors, []);
    await p.close();
  },
};
let failed = 0;
for (const [name, t] of Object.entries(tests)) {
  try { await t(); console.log("ok  ", name); } catch (e) { failed++; console.log("FAIL", name, "\n", e.stack); }
}
proc.kill();
server.close();
await sleep(500);
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
process.exit(failed ? 1 : 0);
