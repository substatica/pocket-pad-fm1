// Goes before a sketch in the base's simulator (tests/build_sim.sh): what that simulator does not have.
//   POCKET_STORE  a file that keeps the storage between runs, as the flash does
//   POCKET_HOST   the USB host's state (SMCPAD_USBHOST_*), 0 = a computer is attached
//   POCKET_INTRO  the intro at power-on, whatever is stored (intros.h; 0: none)
#include <SMCPad.h>
#include <usb_host_br25.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void smcpad_usbhost_enable(int) {}
int smcpad_usbhost_state(void) { const char *s = getenv("POCKET_HOST"); return s ? atoi(s) : 0; }
static int simUsbPower(void) { return !getenv("POCKET_ALONE"); }        // set: nothing is attached
#define smcpad_usb_power simUsbPower
int smcpad_usbhost_log(uint32_t, smcpad_usbhost_log_t *) { return 0; }
extern "C" uint32_t smcpad_usb_log(uint32_t *, uint32_t) { return 0; }

struct SimStore { int len[49]; uint8_t data[49][64]; };
static bool simStore(SimStore &s, const char *mode) {
  memset(&s, 0, mode[0] == 'r' ? sizeof s : 0);
  FILE *f = fopen(getenv("POCKET_STORE"), mode);
  if (!f) return false;
  size_t n = mode[0] == 'r' ? fread(&s, sizeof s, 1, f) : fwrite(&s, sizeof s, 1, f);
  fclose(f);
  return n == 1;
}
static const int SIM_KEY_INTRO = 8;                                     // PocketHost.ino's KEY_INTRO
static int simStoreRead(int key, void *buf, int len) {
  if (key == SIM_KEY_INTRO && getenv("POCKET_INTRO") && len >= 1) {        // set: this intro, whatever is stored
    *(uint8_t *)buf = (uint8_t)atoi(getenv("POCKET_INTRO"));
    return 1;
  }
  SimStore s;
  if (!simStore(s, "rb") || !s.len[key]) return -1;
  if (len > s.len[key]) len = s.len[key];
  memcpy(buf, s.data[key], len);
  return len;
}
static int simStoreWrite(int key, const void *buf, int len) {
  SimStore s;
  simStore(s, "rb");
  memcpy(s.data[key], buf, len);
  s.len[key] = len;
  return simStore(s, "wb") ? len : -1;
}
#define smcpad_store_read simStoreRead
#define smcpad_store_write simStoreWrite

// The update's flash (update.h): POCKET_FLASH, a file of the 512 KB as stored, made with a running firmware's directory
// when missing; read below the VM through the cipher with this chip's key, as the SFC does. The copy writes it, leaves
// its result for the next start (POCKET_FLASH.crumb) and ends the run, as the restart does.
#define POCKET_SIM
#include "update.h"
#include "restore.h"
static const uint16_t SIM_KEY = 0x980F;
static const uint32_t SIM_RUNNING = 0x26350;      // the running firmware's size, in its directory
static uint8_t simFlash[0x80000];
static bool simFlashLoaded;
static void simFlashSave() {
  FILE *f = fopen(getenv("POCKET_FLASH"), "wb");
  if (f) { fwrite(simFlash, sizeof simFlash, 1, f); fclose(f); }
}
static void simFlashLoad() {
  if (simFlashLoaded) return;
  simFlashLoaded = true;
  const char *path = getenv("POCKET_FLASH");
  FILE *f = path ? fopen(path, "rb") : 0;
  if (path) atexit(simFlashSave);                 // (once, when the run ends)
  if (f && fread(simFlash, sizeof simFlash, 1, f) == 1) { fclose(f); return; }
  if (f) fclose(f);
  memset(simFlash, 0xFF, sizeof simFlash);
  uint8_t dir[32] = { 0 };
  dir[4] = 0x20; dir[5] = 0x81; dir[6] = 0xE0; dir[7] = 0x01;                  // entry 0x1E08120
  for (int i = 0; i < 4; i++) dir[8 + i] = SIM_RUNNING >> (8 * i) & 0xFF;
  fwupdate::cipher(dir, sizeof dir, fwupdate::APP, SIM_KEY);
  memcpy(simFlash + fwupdate::APP, dir, sizeof dir);
}
// (writes outside the free flash are refused, as a bug would be caught: the restore hands over at 0x1000, nothing writes
// the VM, sector 0 or the pad's data)
static int flashErase(uint32_t a) {
  simFlashLoad();
  if (a & 0xFFF || a < RESTORE_DEST || a >= fwupdate::VM) return -1;
  memset(simFlash + a, 0xFF, 0x1000);
  return 0;
}
static int flashProgram(uint32_t a, const uint8_t *d, uint32_t n) {
  simFlashLoad();
  if (!n || (a & 255) + n > 256 || a < RESTORE_DEST || a >= fwupdate::VM) return -1;
  for (uint32_t i = 0; i < n; i++) simFlash[a + i] &= d[i];
  return 0;
}
static void flashRead(uint32_t a, uint8_t *d, uint32_t n) {
  simFlashLoad();
  memcpy(d, simFlash + a, n);
  if (a < fwupdate::VM) fwupdate::cipher(d, n, a, SIM_KEY);
}
static uint16_t chipKey() { return getenv("POCKET_KEY") ? (uint16_t)strtol(getenv("POCKET_KEY"), 0, 16) : SIM_KEY; }
static uint32_t takeCopyResult() {
  char crumb[512];
  snprintf(crumb, sizeof crumb, "%s.crumb", getenv("POCKET_FLASH") ? getenv("POCKET_FLASH") : "");
  FILE *f = fopen(crumb, "rb");
  uint32_t v = 0;
  if (f) { if (fread(&v, sizeof v, 1, f) != 1) v = 0; fclose(f); remove(crumb); }
  return v;
}
static void copyAndReset(uint32_t dst, uint32_t src, uint32_t len, uint32_t erase) {
  simFlashLoad();
  memset(simFlash + dst, 0xFF, erase);
  memmove(simFlash + dst, simFlash + src, len);
  char crumb[512];
  snprintf(crumb, sizeof crumb, "%s.crumb", getenv("POCKET_FLASH"));
  FILE *f = fopen(crumb, "wb");
  uint32_t v = 0x5CD00000u;
  if (f) { fwrite(&v, sizeof v, 1, f); fclose(f); }
  printf("{\"restart\":\"update\"}\n");
  fflush(stdout);
  exit(0);
}
// the soft key's download mode: the simulator has no ROM, so it says so and stops
static void enterRomDownload() {
  printf("{\"restart\":\"rom-download\"}\n");
  fflush(stdout);
  exit(0);
}
// the restore's restart: the installer runs next (tests/restore_test.cpp runs it on POCKET_FLASH)
static void restartForRestore() {
  printf("{\"restart\":\"restore\"}\n");
  fflush(stdout);
  exit(0);
}
