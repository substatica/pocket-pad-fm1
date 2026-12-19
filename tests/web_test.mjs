// The flash page's logic against a simulated Pocket:  node --test tests/web_test.mjs
// Also against the real backup and images when they are here (backups/, build/base/: not in the repository).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import "../web/vendor/smcpad.js";
import * as C from "../web/js/core.js";
import { FakePocket, fakeFactory, fakeApp, MODELS } from "./web_sim.js";

const root = new URL("../", import.meta.url);
const boot = new Uint8Array(11424).map((_, i) => (i * 5) & 0xff), install = new Uint8Array(2776).map((_, i) => (i * 11) & 0xff);
const eq = (a, b, m) => assert.ok(C.same(a, b), m || "bytes differ");
const link = async (pad) => (await C.findFactory(pad.midiAccess())).link;

test("the backup is the flash, and reading writes nothing", async () => {
  const pad = new FakePocket(), before = pad.raw.slice();
  const l = await link(pad), seen = [];
  const view = await C.readFactory(l, (p) => seen.push(p));
  eq(view, fakeFactory());
  const { vm } = C.checkFactory(view);
  assert.equal(vm, 0x26000);
  eq(C.viewToRaw(view, vm), pad.raw);
  eq(pad.raw, before);
  assert.deepEqual([...new Set(pad.log.map((x) => x[0]))].sort(), [0x11, 0x23]);
  assert.equal(seen.at(-1), 100);
});

test("the Donner Starrypad Mini is the same pad: found, backed up, installed", async () => {
  const pad = new FakePocket({ model: MODELS.donner }), f = await C.findFactory(pad.midiAccess());
  assert.equal(f.name, "STARRYPAD MINI_010");
  const view = await C.readFactory(f.link);
  await C.installBootloader(f.link, view, { boot, install });
  pad.powerCycle();
  assert.equal(pad.mode, "boot");
});

test("another pad answering on a Sinco port is not installed over", async () => {
  const pad = new FakePocket({ model: { port: "SINCO PAD", version: "OTHER PAD_001" } });
  assert.equal(await C.findFactory(pad.midiAccess()), null);
  const old = pad.raw.slice();
  const l = (await import("../web/vendor/pocketinstall.js")).Sinco;
  const access = pad.midiAccess(), input = [...access.inputs.values()].find((p) => p.name === "SINCO PAD");
  const output = [...access.outputs.values()].find((p) => p.name === "SINCO PAD");
  await assert.rejects(C.installBootloader(new l(input, output), fakeFactory(), { boot, install }), (e) => e.code === "model");
  eq(pad.raw, old, "nothing written");
});

test("a damaged backup is refused", () => {
  for (const at of [0x1004, 0x8000, 0x1060, 0x50]) {
    const v = fakeFactory();
    v[at] ^= 4;
    assert.throws(() => C.checkFactory(v), C.InstallError, at.toString(16));
  }
});

test("the install, the power cycle, the firmware", async () => {
  const pad = new FakePocket(), l = await link(pad), view = await C.readFactory(l), old = pad.raw.slice(), steps = [];
  await C.installBootloader(l, view, { boot, install }, (k) => { if (steps.at(-1) !== k) steps.push(k); });
  assert.deepEqual(steps, ["check", "write", "verify", "sector0"]);
  eq(pad.raw.subarray(0x1000, 0x41000), old.subarray(0x1000, 0x41000), "the factory firmware is still there");
  eq(pad.raw.subarray(0x4d000), old.subarray(0x4d000), "calibration");
  pad.powerCycle();
  assert.equal(pad.mode, "boot");
  eq(pad.raw.subarray(0x7e000), old.subarray(0x7e000), "calibration after the install");
  const [dev] = [await pad.usb().requestDevice()], dfu = new SMCPAD.Dfu(dev);
  assert.equal(C.checkOpen(pad.raw).app, false);
  await dfu.open();
  await dfu.download(0, fakeApp());
  assert.equal(C.checkOpen(pad.raw).app, true);
});

test("no answer to the sector 0 write: the original comes back", async () => {
  for (const n of [1, 3]) {
    const pad = new FakePocket(), l = await link(pad), view = await C.readFactory(l), s0 = pad.raw.slice(0, 0x1000);
    l.recv = ((r) => (ms) => r.call(l, Math.min(ms, 30)))(l.recv);
    pad.fault.dropWrite0 = n;
    await assert.rejects(C.installBootloader(l, view, { boot, install }), { code: "verify" });
    eq(pad.raw.subarray(0, 0x1000), s0);
    pad.powerCycle();
    assert.equal(pad.mode, "factory");
  }
});

test("a bad write, another pad, flash in use: nothing that matters changes", async () => {
  for (const [spoil, code] of [[(p) => { p.fault.corruptAt = 0x43000; }, "verify"], [(p) => { p.raw[0x7e010] ^= 1; p.view = null; }, "other"]]) {
    const pad = new FakePocket(), l = await link(pad), view = await C.readFactory(l);
    spoil(pad);
    await assert.rejects(C.installBootloader(l, view, { boot, install }), { code });
    pad.powerCycle();
    assert.equal(pad.mode, "factory");
  }
  const v = fakeFactory();
  v[0x44000] = 0;
  const pad = new FakePocket({ view: v });
  await assert.rejects(C.installBootloader(await link(pad), v, { boot, install }), { code: "layout" });
});

test("the zip opens elsewhere and its checksums hold", async () => {
  const view = fakeFactory(), raw = C.viewToRaw(view, 0x26000);
  const z = await C.packBackup({ version: "SMC-PAD Pocket_004", raw, view });
  const f = new URL("build/web_test.zip", root);
  fs.mkdirSync(new URL("build/", root), { recursive: true });
  fs.writeFileSync(f, z);
  const py = process.platform === "win32" ? "python" : "python3";
  const out = JSON.parse(execFileSync(py, ["-c", `
import zipfile, sys, json, hashlib
z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
i = json.loads(z.read("info.json"))
print(json.dumps({"names": z.namelist(), "ok": all(hashlib.sha256(z.read(n)).hexdigest() == h for n, h in i["sha256"].items())}))`,
  process.platform === "win32" ? f.pathname.slice(1) : f.pathname]));
  fs.unlinkSync(f);
  assert.deepEqual(out, { names: ["raw.bin", "view.bin", "info.json", "README.txt"], ok: true });
  assert.match(C.backupName("SMC-PAD Pocket_004"), /^SMC_PAD_Pocket_004_\d{8}_\d{4}\.zip$/);
});

// ------------------------------------------------------------------ with the real files

// each pad's newest backup (a pad backed up twice has two)
const backups = fs.existsSync(new URL("backups/", root)) ? Object.values(Object.fromEntries(
  fs.readdirSync(new URL("backups/", root)).filter((f) => f.endsWith("_view.bin")).sort()
    .map((f) => [f.replace(/_\d{8}_\d{6}_view\.bin$/, ""), f]))) : [];
const real = (p) => new Uint8Array(fs.readFileSync(new URL(p, root)));
const haveBase = fs.existsSync(new URL("build/base/boot.bin", root));

for (const backup of backups)
test(`the real backup ${backup} passes, and its raw form is what the Python tool made`, () => {
  const view = real(`backups/${backup}`);
  eq(C.viewToRaw(view, C.checkFactory(view).vm), real(`backups/${backup.replace("_view", "_raw")}`));
});

for (const backup of backups)
test(`the real install on ${backup} writes the same bytes as tools/pocket.py`, { skip: !haveBase }, async () => {
  const view = real(`backups/${backup}`), pad = new FakePocket({ view, vm: C.checkFactory(view).vm });
  await C.installBootloader(await link(pad), view, { boot: real("build/base/boot.bin"), install: real("build/base/install.bin") });
  const py = `
import sys; sys.path.insert(0, "tools")
import pocket as P
J = P.load_base(); view = open(sys.argv[1], "rb").read(); vm = P.B.check(view)[1]; P.say = lambda *a: None
s = P.SimPad(view, vm); P.do_install(J, s, view, vm, True); P.check_simulated(J, s, view, vm)
sys.stdout.buffer.write(bytes(s.raw))`;
  const exe = process.platform === "win32" ? "python" : "python3";
  eq(pad.raw, new Uint8Array(execFileSync(exe, ["-c", py, `backups/${backup}`], { cwd: root, maxBuffer: 1 << 21 })));
  pad.powerCycle();
  assert.equal(pad.mode, "boot");
  const app = real("build/PocketHost.bin");
  assert.ok(SMCPAD.validateAppArea(app).ok);
});

test("no text key is given twice in a language (the second would silently replace the first)", () => {
  const src = fs.readFileSync(new URL("web/js/i18n.js", root), "utf8");
  const [en, ja] = src.slice(src.indexOf("const TEXTS")).split(/\n  ja: \{/);
  for (const [name, part] of [["en", en], ["ja", ja.slice(0, ja.indexOf("\n  },"))]]) {
    const keys = [...part.matchAll(/^ {4}(\w+):/gm)].map((m) => m[1]);
    assert.ok(keys.length > 40, `${name}: keys found`);
    assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), [], `${name}: keys given twice`);
  }
});

test("every page links its source", async () => {
  const SRC = "https://github.com/substatica/pocket-pad-fm1";
  for (const page of ["index.html", "presets.html"])
    assert.ok(fs.readFileSync(new URL(`web/${page}`, root), "utf8").includes(`href="${SRC}"`), page);
  for (const page of ["install/index.html", "manual/index.html"])               // their footer is a text of i18n.js
    assert.ok(fs.readFileSync(new URL(`web/${page}`, root), "utf8").includes('data-t="footer"'), page);
  const src = fs.readFileSync(new URL("web/js/i18n.js", root), "utf8");
  assert.equal([...src.matchAll(/^ {4}footer: .*\n.*\n?/gm)].filter((m) => m[0].includes(`href=\\"${SRC}\\"`)).length, 2,
    "the footer in English and Japanese");
});

test("every page has the same navigation, in the same order, and marks itself", () => {
  const nav = (page) => {
    const html = fs.readFileSync(new URL(`web/${page}`, root), "utf8"), n = html.match(/<nav>(.*)<\/nav>/)[1];
    const at = new URL(page, "https://x/");
    return [...n.matchAll(/<a href="([^"]+)"([^>]*)>/g)].map(([, h, rest]) => new URL(h, at).pathname + (rest.includes("aria-current") ? " *" : ""));
  };
  const pages = { "install/index.html": "/install/index.html", "index.html": "/index.html", "presets.html": "/presets.html",
    "manual/index.html": "/manual/index.html" };
  for (const [page, self] of Object.entries(pages))
    assert.deepEqual(nav(page), Object.values(pages).map((p) => p + (p === self ? " *" : "")), page);
});
