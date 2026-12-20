// Putting the factory firmware back, end to end on a simulated flash: the firmware's side (sketches/PocketHost/restore.h)
// stages and hands over, the chip restarts, and the installer (fw/restore/restore.c, built for this computer with the
// base's jlfs.c) runs at every start until the factory firmware is there. Then the same with a power cut at every single
// erase and write, one run each: every cut must end in the factory firmware or back in Pocket Pad FM-1, except a cut
// while the sector at 0x1000 is being written, which needs the chip's ROM download mode.
//   tests/restore_test.sh (Linux or WSL) makes the inputs with the base's jlimage.py, builds this and runs it.
//   restore_test <dir>: factory.bin (the factory app area 0x1000..0x26000, plain), factory_stored.bin (the same as the
//   chip stores it, by jlimage.py), boot.bin, installer.bin, untagged.bin, app.bin (app areas: the bootloader, the restore
//   installer, the base's installer, Pocket Pad FM-1), badvm.bin (a factory area with its VM elsewhere); with backup_raw.bin (a real backup, as stored),
//   the whole flash is set up from it and must come out as it, byte for byte, below 0x75000.
#include "../sketches/PocketHost/restore.h"
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string>
#include <vector>

typedef uint8_t u8;
typedef uint32_t u32;
using namespace fwrestore;
using Bytes = std::vector<uint8_t>;

static int failed = 0;
#define CHECK(c) do { if (!(c)) { printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); failed++; } } while (0)

// ---------------------------------------------------------------- the flash, with a power cut at operation number cutAt
static Bytes raw(0x80000, 0xFF);
static const uint16_t KEY = 0x980F;
static long ops = 0, cutAt = -1;
static u32 cutAddr;
static jmp_buf power;                               // where a cut, a restart or a halt goes
enum { CUT = 1, RESTART = 2, HALT = 3 };
static std::vector<u32> failProgram;                // the app's writes into these sectors fail (handover tests)

static void op(u32 addr, u32 len, bool erase) {     // a cut leaves the operation half done
  if (ops++ != cutAt) return;
  cutAddr = addr;
  if (erase) memset(&raw[addr], 0xFF, len / 2);
  longjmp(power, CUT);
}

extern "C" {
int flash_begin(void) { return 0; }
int flash_erase_sector(u32 a) {
  if (a & 0xFFF || a < RESTORE_DEST || a >= RESTORE_ERASE_END) { printf("installer erases %#x\n", a); failed++; return -1; }
  op(a, SECTOR, true);
  memset(&raw[a], 0xFF, SECTOR);
  return 0;
}
int flash_program(u32 a, const u8 *d, u32 n) {
  if (!n || (a & 255) + n > 256 || a < RESTORE_DEST || a >= RESTORE_ERASE_END) { printf("installer writes %#x\n", a); failed++; return -1; }
  for (u32 i = 0; i < n / 2; i++) raw[a + i] &= d[i];
  op(a, n, false);
  for (u32 i = 0; i < n; i++) raw[a + i] &= d[i];
  return 0;
}
int flash_read(u32 a, u8 *d, u32 n) { memcpy(d, &raw[a], n); return 0; }
int flash_read_sr(u32 *a, u32 *b) { *a = *b = 0; return 0; }
int flash_unprotect(void) { return 0; }
void wdt_kick(void) {}
void restore_main(u32 chip_key);
void restore_restart(void) { longjmp(power, RESTART); }
void restore_halt(void) { longjmp(power, HALT); }
}

// the firmware's flash: writes only in the free flash and at 0x1000 (the handover); reads through the cipher below the VM
static int appErase(uint32_t a) {
  if (a & 0xFFF || a < RESTORE_DEST || a >= fwupdate::VM) { printf("firmware erases %#x\n", a); failed++; return -1; }
  op(a, SECTOR, true);
  memset(&raw[a], 0xFF, SECTOR);
  return 0;
}
static int appProgram(uint32_t a, const uint8_t *d, uint32_t n) {
  if (!n || (a & 255) + n > 256 || a < RESTORE_DEST || a >= fwupdate::VM) { printf("firmware writes %#x\n", a); failed++; return -1; }
  for (u32 s : failProgram) if ((a & ~0xFFFu) == s) return -1;
  for (u32 i = 0; i < n / 2; i++) raw[a + i] &= d[i];
  op(a, n, false);
  for (u32 i = 0; i < n; i++) raw[a + i] &= d[i];
  return 0;
}
static void appRead(uint32_t a, uint8_t *d, uint32_t n) {
  memcpy(d, &raw[a], n);
  if (a < fwupdate::VM) fwupdate::cipher(d, n, a, KEY);
}
static Flash flashOps = { appErase, appProgram, appRead, KEY };

// ---------------------------------------------------------------- the inputs
static Bytes load(const std::string &path, bool must = true) {
  FILE *f = fopen(path.c_str(), "rb");
  if (!f) { if (must) { perror(path.c_str()); exit(2); } return {}; }
  Bytes v;
  for (int c; (c = fgetc(f)) != EOF;) v.push_back((uint8_t)c);
  fclose(f);
  return v;
}
static Bytes stored(Bytes b, u32 at) { fwupdate::cipher(b.data(), b.size(), at, KEY); return b; }
static Bytes slice(const Bytes &b, size_t from, size_t to) { return Bytes(b.begin() + from, b.begin() + to); }
static bool same(u32 at, const Bytes &b) { return !memcmp(&raw[at], b.data(), b.size()); }
static bool empty(u32 from, u32 to) { for (u32 a = from; a < to; a++) if (raw[a] != 0xFF) return false; return true; }

static Bytes factory, factoryStored, bootArea, instArea, untagged, appArea, badVm, otherModel, vmOver, backup;
static Bytes slotStored, appStored, sector0, data;

// a pad with Pocket Pad FM-1: sector 0 and the pad's data as the factory left them, the bootloader at 0x1000, the
// firmware at 0x9000, presets in the VM
static void setUp() {
  std::fill(raw.begin(), raw.end(), 0xFF);
  memcpy(&raw[0], sector0.data(), sector0.size());
  memcpy(&raw[RESTORE_ERASE_END], data.data(), data.size());
  memcpy(&raw[RESTORE_DEST], slotStored.data(), slotStored.size());
  memcpy(&raw[fwupdate::APP], appStored.data(), appStored.size());
  memset(&raw[fwupdate::VM], 0x5A, 0x100);
  ops = 0;
  cutAt = -1;
  failProgram.clear();
}

// ---------------------------------------------------------------- what the page sends
static uint32_t crcOf(const Bytes &b) { return fwupdate::crc32(0, b.data(), b.size()); }
static Result sendPart(Restorer &r, uint8_t part, const Bytes &b, uint32_t crc) {
  Result res = r.begin(part, b.size(), crc);
  for (uint32_t o = 0; res == OK && o < b.size(); o += CHUNK)
    res = r.piece(part, o, b.data() + o, b.size() - o < CHUNK ? b.size() - o : CHUNK);
  return res;
}
static Result stageAndGo(Restorer &r, const Bytes &image, const Bytes &inst) {
  Result res = sendPart(r, IMAGE, image, crcOf(image));
  if (res == OK) res = sendPart(r, INSTALLER, inst, crcOf(inst));
  return res == OK ? r.go() : res;
}

// ---------------------------------------------------------------- what the chip runs
enum Outcome { APP, DFU, FACTORY, FACTORY_LEFTOVERS, BRICK, STUCK, STILL_INSTALLING, POWER_CUT };
static const char *NAMES[] = { "Pocket Pad FM-1", "bootloader waiting for an update", "factory", "factory with leftovers",
                               "dead: ROM download mode", "installer halted", "installer still running", "power cut" };

// What starts from 0x1000. The chip's loader runs what is there: we know the three things that may be.
static Outcome boot(int limit = 6) {
  for (volatile int n = 0; n < limit; n++) {
    if (same(RESTORE_DEST, slotStored))
      return same(fwupdate::APP, appStored) ? APP : DFU;
    if (same(RESTORE_DEST, factoryStored))
      return empty(RESTORE_VM, RESTORE_ERASE_END) ? FACTORY : FACTORY_LEFTOVERS;
    Bytes instSector = stored(instArea, RESTORE_DEST);
    instSector.resize(SECTOR, 0);
    for (u32 i = instArea.size(); i < SECTOR; i++) instSector[i] = 0xFF;          // the rest of the sector, as erased
    if (!same(RESTORE_DEST, instSector)) return BRICK;
    switch (setjmp(power)) {
    case 0: restore_main(KEY); return STILL_INSTALLING;                          // (it always restarts or halts)
    case CUT: return POWER_CUT;                                                   // (the caller starts it again)
    case RESTART: break;
    case HALT: return STUCK;
    }
  }
  return STILL_INSTALLING;
}

// A whole restore with a power cut at operation `cut` (-1: none). Where the cut fell: *phase 0 none, 1 firmware, 2
// installer, and its address.
static Outcome run(long cut, const Bytes &image, int *phase = 0, u32 *addr = 0) {
  setUp();
  Restorer r(flashOps);
  cutAt = cut;
  int where = 0;
  switch (setjmp(power)) {
  case 0: {
    Result res = stageAndGo(r, image, instArea);
    if (res != OK) { printf("restore refused: %d\n", res); failed++; return APP; }
    CHECK(r.readyToRestart());
    break;
  }
  case CUT: where = 1; break;
  }
  if (!where) {                                         // the restart, and the installer with the cut still armed
    Outcome o = boot(1);
    if (o == POWER_CUT) where = 2;
    else if (o != STILL_INSTALLING) { cutAt = -1; if (phase) *phase = 0; return o; }
  }
  cutAt = -1;                                           // power back: start again, as often as it takes
  if (phase) *phase = where;
  if (addr) *addr = cutAddr;
  return boot();
}

// ---------------------------------------------------------------- the tests
static void testWhole() {
  ops = 0;
  long before = ops;
  Outcome o = run(-1, factory);
  printf("restore: %s, %ld erases and writes\n", NAMES[o], ops - before);
  CHECK(o == FACTORY);
  CHECK(same(RESTORE_DEST, factoryStored));
  CHECK(empty(RESTORE_VM, RESTORE_ERASE_END));
  CHECK(same(0, sector0));
  CHECK(same(RESTORE_ERASE_END, data));
  if (!backup.empty()) {
    bool all = !memcmp(raw.data(), backup.data(), RESTORE_ERASE_END);
    printf("the real backup, 0..0x75000 byte for byte: %s\n", all ? "yes" : "NO");
    CHECK(all);
  }
}

static void testCuts() {
  setUp();
  run(-1, factory);
  long total = ops;
  int fatal = 0, leftovers = 0, app = 0, factoryOk = 0;
  for (long k = 0; k < total; k++) {
    int phase = 0;
    u32 addr = 0;
    Outcome o = run(k, factory, &phase, &addr);
    bool atDest = addr >= RESTORE_DEST && addr < RESTORE_DEST + SECTOR;
    if (o == BRICK) {
      fatal++;
      if (!atDest) { printf("cut %ld (phase %d, %#x): %s\n", k, phase, addr, NAMES[o]); failed++; }
    } else if (o == FACTORY_LEFTOVERS) {
      leftovers++;
      if (phase != 2 || addr < RESTORE_IMAGE || addr > RESTORE_HDR) { printf("cut %ld (%#x): %s\n", k, addr, NAMES[o]); failed++; }
    } else if (o == APP) {
      app++;
      if (phase != 1) { printf("cut %ld (phase %d, %#x): %s\n", k, phase, addr, NAMES[o]); failed++; }
    } else if (o == FACTORY) {
      factoryOk++;
      if (!same(RESTORE_DEST, factoryStored) || !same(RESTORE_ERASE_END, data) || !same(0, sector0)) {
        printf("cut %ld: factory but not the backup\n", k); failed++;
      }
    } else {
      printf("cut %ld (phase %d, %#x): %s\n", k, phase, addr, NAMES[o]);
      failed++;
    }
  }
  printf("a power cut at each of the %ld erases and writes: %d back in Pocket Pad FM-1, %d factory, %d factory with "
         "leftovers in its empty VM, %d dead (all writing the sector at 0x1000)\n", total, app, factoryOk, leftovers, fatal);
}

// What was staged goes bad between the handover and the installer: the bootloader comes back.
static void testRollBack() {
  for (int what = 0; what < 3; what++) {
    setUp();
    Restorer r(flashOps);
    CHECK(stageAndGo(r, factory, instArea) == OK);
    if (what == 0) raw[RESTORE_IMAGE + 0x5000] ^= 1;               // the image
    if (what >= 1) raw[RESTORE_HDR + 4] ^= 1;                       // the header: the copy must start a bootloader
    if (what == 2) raw[RESTORE_BACK + 0x40] ^= 1;                   // ... and that copy too: nothing safe to do
    Outcome o = boot();
    CHECK(o == (what < 2 ? APP : STUCK));
    printf("staging damaged after the handover (%s): %s\n", what == 0 ? "image" : what == 1 ? "header" : "header and copy",
           NAMES[o]);
  }
  // with a power cut at every step of putting the bootloader back
  setUp();
  {
    Restorer r(flashOps);
    CHECK(stageAndGo(r, factory, instArea) == OK);
  }
  Bytes staged = raw;
  raw[RESTORE_IMAGE + 0x5000] ^= 1;
  staged = raw;
  long start = ops;
  CHECK(boot() == APP);
  long total = ops - start;
  int fatal = 0;
  for (long k = 0; k < total; k++) {
    raw = staged;
    ops = 0;
    cutAt = k;
    Outcome o = boot(1);
    cutAt = -1;
    if (o == STILL_INSTALLING || o == POWER_CUT) o = boot();
    if (o == BRICK) {
      fatal++;
      if (cutAddr < RESTORE_DEST || cutAddr >= RESTORE_DEST + SECTOR) { printf("roll back cut %ld: %#x\n", k, cutAddr); failed++; }
    } else CHECK(o == APP);
  }
  printf("putting the bootloader back, a power cut at each of its %ld erases and writes: %d dead (the sector at 0x1000)\n",
         total, fatal);
}

static void testRefusals() {
  Bytes noise(RESTORE_IMAGE_LEN);
  for (size_t i = 0; i < noise.size(); i++) noise[i] = (uint8_t)(i * 7 + (i >> 9));
  struct { const char *what; Result want; } cases[] = {
    { "nothing sent", IDLE }, { "image only", IDLE }, { "wrong CRC announced", CRC }, { "not an app area", NOT_AN_APP },
    { "VM elsewhere", NOT_FACTORY }, { "the base's installer as ours", NOT_INSTALLER },
    { "the other model's factory firmware", LAYOUT }, { "its VM over the pad's data", LAYOUT },
  };
  for (int c = 0; c < 8; c++) {
    setUp();
    Bytes before = raw;
    Restorer r(flashOps);
    Result res = OK;
    if (c == 1) sendPart(r, IMAGE, factory, crcOf(factory));
    if (c == 2) { sendPart(r, IMAGE, factory, crcOf(factory) ^ 1); sendPart(r, INSTALLER, instArea, crcOf(instArea)); }
    if (c == 3) { sendPart(r, IMAGE, noise, crcOf(noise)); sendPart(r, INSTALLER, instArea, crcOf(instArea)); }
    if (c == 4) { sendPart(r, IMAGE, badVm, crcOf(badVm)); sendPart(r, INSTALLER, instArea, crcOf(instArea)); }
    if (c == 5) { sendPart(r, IMAGE, factory, crcOf(factory)); sendPart(r, INSTALLER, untagged, crcOf(untagged)); }
    if (c >= 6) {                                                    // refused on its first piece, before it is stored
      const Bytes &im = c == 6 ? otherModel : vmOver;
      CHECK(r.begin(IMAGE, RESTORE_IMAGE_LEN, crcOf(im)) == OK);
      CHECK(r.piece(IMAGE, 0, im.data(), CHUNK) == LAYOUT);
      CHECK(r.received(IMAGE) == 0);
      sendPart(r, INSTALLER, instArea, crcOf(instArea));
    }
    res = c >= 6 ? (r.go() == IDLE ? LAYOUT : OK) : r.go();
    CHECK(res == cases[c].want);
    CHECK(!r.readyToRestart());
    CHECK(!memcmp(raw.data(), before.data(), RESTORE_IMAGE));        // nothing below the staging was touched
    CHECK(!memcmp(&raw[RESTORE_HDR], &before[RESTORE_HDR], 0x80000 - RESTORE_HDR));
    if (res != cases[c].want) printf("  %s: %d, not %d\n", cases[c].what, res, cases[c].want);
  }
  setUp();
  Restorer r(flashOps);
  CHECK(r.begin(3, 100, 0) == REFUSED);
  CHECK(r.begin(IMAGE, RESTORE_IMAGE_LEN - 1, 0) == BAD_SIZE);
  CHECK(r.begin(INSTALLER, RESTORE_INST_MAX + 1, 0) == BAD_SIZE);
  CHECK(r.begin(INSTALLER, 0x100, 0) == BAD_SIZE);
  CHECK(r.piece(IMAGE, 0, factory.data(), CHUNK) == IDLE);
  CHECK(r.begin(IMAGE, RESTORE_IMAGE_LEN, crcOf(factory)) == OK);
  CHECK(r.piece(IMAGE, CHUNK, factory.data() + CHUNK, CHUNK) == ORDER);
  CHECK(r.piece(IMAGE, 0, factory.data(), CHUNK) == OK);
  CHECK(r.piece(IMAGE, 0, factory.data(), CHUNK) == OK);            // again: its answer was lost
  CHECK(r.piece(IMAGE, CHUNK, factory.data() + CHUNK, 100) == ORDER);
  CHECK(r.received(IMAGE) == CHUNK);
  r.abandon();
  CHECK(r.piece(IMAGE, CHUNK, factory.data() + CHUNK, CHUNK) == IDLE);

  // a firmware that reaches into the staging
  setUp();
  uint8_t dir[32];
  appRead(fwupdate::APP, dir, 32);
  u32 big = RESTORE_LOW - fwupdate::APP + 1;
  memcpy(dir + 8, &big, 4);
  fwupdate::cipher(dir, 32, fwupdate::APP, KEY);
  memcpy(&raw[fwupdate::APP], dir, 32);
  Restorer r2(flashOps);
  CHECK(!r2.room());
  CHECK(r2.begin(IMAGE, RESTORE_IMAGE_LEN, 0) == NO_ROOM);

  // the pad's data, as the page compares it with the backup
  setUp();
  uint32_t crcs[DATA_SECTORS];
  Restorer r3(flashOps);
  r3.dataCrcs(crcs);
  for (u32 s = 0; s < DATA_SECTORS; s++) CHECK(crcs[s] == fwupdate::crc32(0, &data[s * SECTOR], SECTOR));
}

// The installer does not read back at 0x1000: the bootloader is put back, or, if that fails as well, the firmware says so.
static void testHandOverFails() {
  setUp();
  Restorer r(flashOps);
  failProgram = { RESTORE_DEST };
  CHECK(stageAndGo(r, factory, instArea) == LOST);                   // (the copy cannot go back either: same sector)
  CHECK(!r.readyToRestart());
  setUp();
  // the installer's own bytes refused at 0x1000, the bootloader's taken: program fails only for what is not the copy
  struct Picky {
    static int program(uint32_t a, const uint8_t *d, uint32_t n) {
      if ((a & ~0xFFFu) == RESTORE_DEST) {
        Bytes want = slice(slotStored, a - RESTORE_DEST, a - RESTORE_DEST + n);
        if (memcmp(d, want.data(), n)) return -1;
      }
      return appProgram(a, d, n);
    }
  };
  Flash picky = { appErase, Picky::program, appRead, KEY };
  Restorer r3(picky);
  CHECK(sendPart(r3, IMAGE, factory, crcOf(factory)) == OK);
  CHECK(sendPart(r3, INSTALLER, instArea, crcOf(instArea)) == OK);
  CHECK(r3.go() == HANDOVER);
  CHECK(!r3.readyToRestart());
  CHECK(same(RESTORE_DEST, slotStored));                             // nothing changed: Pocket Pad FM-1 starts again
  CHECK(boot() == APP);
}

int main(int argc, char **argv) {
  if (argc < 2) { fprintf(stderr, "usage: restore_test <dir>\n"); return 2; }
  std::string d = std::string(argv[1]) + "/";
  factory = load(d + "factory.bin");
  factoryStored = load(d + "factory_stored.bin");
  bootArea = load(d + "boot.bin");
  instArea = load(d + "installer.bin");
  untagged = load(d + "untagged.bin");
  appArea = load(d + "app.bin");
  badVm = load(d + "badvm.bin");
  otherModel = load(d + "othermodel.bin");
  vmOver = load(d + "vmover.bin");
  backup = load(d + "backup_raw.bin", false);
  if (factory.size() != RESTORE_IMAGE_LEN || factoryStored != stored(factory, RESTORE_DEST)) {
    printf("FAIL: the factory image as this test stores it is not as jlimage.py stores it\n");
    return 1;
  }
  Bytes slot(bootArea);
  slot.resize(RESTORE_SLOT_LEN, 0xFF);
  slotStored = stored(slot, RESTORE_DEST);
  for (u32 i = bootArea.size(); i < RESTORE_SLOT_LEN; i++) slotStored[i] = 0xFF;   // erased flash past the area
  appStored = stored(appArea, fwupdate::APP);
  if (!backup.empty()) {
    sector0 = slice(backup, 0, SECTOR);
    data = slice(backup, RESTORE_ERASE_END, 0x80000);
  } else {
    sector0 = Bytes(SECTOR);
    for (u32 i = 0; i < SECTOR; i++) sector0[i] = (uint8_t)(i * 13 + 5);
    data = Bytes(0x80000 - RESTORE_ERASE_END, 0xFF);
    for (u32 i = 0x4000; i < 0x9000; i++) data[i] = (uint8_t)(i * 31 + 7);
  }
  testWhole();
  testCuts();
  testRollBack();
  testRefusals();
  testHandOverFails();
  if (failed) { printf("%d FAILED\n", failed); return 1; }
  printf("restore: all passed\n");
  return 0;
}
