// sketches/PocketHost/update.h against a simulated flash that deciphers reads as the chip's SFC does.
//   tests/update_test.sh (Linux or WSL): builds this, makes the expected image with the base's jlimage.py, runs it.
//   update_test <firmware.bin> <the same, as jlimage.py stores it at 0x9000 with key 0x980F>
#include "../sketches/PocketHost/update.h"
#include <stdio.h>
#include <stdlib.h>
#include <vector>

using namespace fwupdate;

static int failed = 0;
#define CHECK(c) do { if (!(c)) { printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); failed++; } } while (0)

// 512 KB as stored; the chip reads below the VM through the cipher with its own key
static std::vector<uint8_t> raw(0x80000, 0xFF);
static uint16_t chipKey = 0x980F;
static int failProgramAt = -1, programs = 0;

static int simErase(uint32_t a) {
  if (a & (SECTOR - 1) || a < APP || a >= VM) return -1;        // never the bootloader, the VM or the presets
  memset(&raw[a], 0xFF, SECTOR);
  return 0;
}
static int simProgram(uint32_t a, const uint8_t *d, uint32_t n) {
  if (!n || (a & (PAGE - 1)) + n > PAGE || a < APP || a >= VM) return -1;
  if (programs++ == failProgramAt) return -1;
  for (uint32_t i = 0; i < n; i++) raw[a + i] &= d[i];          // a flash can only clear bits
  return 0;
}
static void simRead(uint32_t a, uint8_t *d, uint32_t n) {
  memcpy(d, &raw[a], n);
  if (a < VM) {                                                 // (reads here are 32-aligned)
    cipher(d, n, a, chipKey);
  }
}

static std::vector<uint8_t> load(const char *path) {
  FILE *f = fopen(path, "rb");
  if (!f) { perror(path); exit(2); }
  std::vector<uint8_t> v;
  for (int c; (c = fgetc(f)) != EOF;) v.push_back((uint8_t)c);
  fclose(f);
  return v;
}

// the running firmware: `image` stored at APP as the bootloader leaves it
static void install(const std::vector<uint8_t> &image) {
  std::fill(raw.begin(), raw.end(), 0xFF);
  std::vector<uint8_t> s(image);
  cipher(s.data(), s.size(), APP, chipKey);
  memcpy(&raw[APP], s.data(), s.size());
}

// what the page does: begin, every piece, finish
static Result send(Updater &u, const std::vector<uint8_t> &fw, uint32_t crc, int skip = -1) {
  Result r = u.begin(fw.size(), crc);
  if (r != OK) return r;
  int i = 0;
  for (uint32_t o = 0; o < fw.size(); o += CHUNK, i++) {
    if (i == skip) continue;
    uint32_t n = fw.size() - o < CHUNK ? fw.size() - o : CHUNK;
    if ((r = u.piece(o, &fw[o], n)) != OK) return r;
  }
  return u.finish();
}

int main(int argc, char **argv) {
  if (argc != 3) { fprintf(stderr, "usage: update_test fw.bin fw_at_0x9000_key_980f.bin\n"); return 2; }
  const std::vector<uint8_t> fw = load(argv[1]), want = load(argv[2]);
  const uint32_t crc = crc32(0, fw.data(), fw.size());
  Flash flash = { simErase, simProgram, simRead, 0x980F };

  {   // the whole way, as the pad will do it; then the copy as smcpad_flash_copy_and_reset makes it
    install(fw);
    Updater u(flash);
    CHECK(u.current() == fw.size());
    CHECK(send(u, fw, crc) == OK);
    CHECK(u.readyToApply());
    CHECK(u.source() >= roundUp(APP + fw.size()) && u.source() + u.eraseLength() <= VM);   // clear of the running one
    CHECK(u.length() == fw.size() && u.eraseLength() % SECTOR == 0);
    std::vector<uint8_t> copy(&raw[u.source()], &raw[u.source()] + u.length());
    CHECK(copy == want);                        // byte for byte what the bootloader's DFU would have stored there
    memcpy(&raw[APP], copy.data(), copy.size());
    std::vector<uint8_t> seen(fw.size());
    simRead(APP, seen.data(), seen.size());
    CHECK(seen == fw);
  }
  {   // the answer to a piece was lost: the same piece again is acknowledged, nothing is written twice
    install(fw);
    Updater u(flash);
    CHECK(u.begin(fw.size(), crc) == OK);
    CHECK(u.piece(0, &fw[0], CHUNK) == OK);
    int before = programs;
    CHECK(u.piece(0, &fw[0], CHUNK) == OK);
    CHECK(programs == before);
    CHECK(u.piece(2 * CHUNK, &fw[2 * CHUNK], CHUNK) == ORDER);   // a gap
    CHECK(!u.readyToApply());
  }
  {   // a piece missing, a wrong CRC, a damaged image whose CRC32 was made for it, too big, nothing begun
    install(fw);
    Updater u(flash);
    CHECK(send(u, fw, crc, 3) == ORDER);
    CHECK(send(u, fw, crc ^ 1) == CRC);
    CHECK(!u.readyToApply());
    std::vector<uint8_t> bad(fw);
    bad[0x400] ^= 0x10;                         // its data CRC16 no longer holds
    CHECK(send(u, bad, crc32(0, bad.data(), bad.size())) == NOT_AN_APP);
    std::vector<uint8_t> other(fw);
    other[5] ^= 0x01;                           // another entry point (0x1E08020), its header CRC made for it:
    uint16_t h = crc16(0, &other[2], 30);       // the bootloader would not start it
    other[0] = h & 0xFF;
    other[1] = h >> 8;
    CHECK(send(u, other, crc32(0, other.data(), other.size())) == NOT_AN_APP);
    CHECK(u.begin(u.largest() + 1, 0) == BAD_SIZE);
    CHECK(u.begin(0x100, 0) == BAD_SIZE);
    Updater idle(flash);
    CHECK(idle.piece(0, &fw[0], CHUNK) == IDLE && idle.finish() == IDLE);
  }
  {   // the wrong key: nothing reads back, nothing is ready
    install(fw);
    Flash wrong = flash;
    wrong.key = 0x1234;
    Updater u(wrong);
    CHECK(send(u, fw, crc) == READ_BACK);
    CHECK(!u.readyToApply());
  }
  {   // a write fails half way
    install(fw);
    Updater u(flash);
    programs = 0;
    failProgramAt = 40;
    CHECK(send(u, fw, crc) == WRITE);
    CHECK(!u.readyToApply());
    failProgramAt = -1;
    CHECK(send(u, fw, crc) == OK);             // and a new attempt from the start works
  }
  {   // the running firmware is untouched by all of it
    install(fw);
    std::vector<uint8_t> before(&raw[APP], &raw[APP] + fw.size());
    Updater u(flash);
    CHECK(send(u, fw, crc) == OK);
    CHECK(std::equal(before.begin(), before.end(), &raw[APP]));
  }
  {   // MIDI's 7 bits there and back, every length
    srand(7);
    for (uint32_t n = 0; n <= CHUNK; n++) {
      uint8_t in[CHUNK], p[CHUNK * 8 / 7 + 8], out[CHUNK];
      for (uint32_t i = 0; i < n; i++) in[i] = (uint8_t)rand();
      uint32_t m = pack(in, n, p);
      CHECK(m == packedSize(n));
      bool seven = true;
      for (uint32_t i = 0; i < m; i++) seven &= p[i] < 0x80;
      CHECK(seven);
      CHECK(unpack(p, m, out) == n && !memcmp(in, out, n));
    }
    uint8_t g[3];
    put7(g, 0x123456, 3);
    CHECK(get7(g, 3) == 0x123456);
  }
  printf("%s\n", failed ? "UPDATE TEST FAILED" : "update test passed");
  return failed != 0;
}
