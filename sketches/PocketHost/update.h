// SMC-PAD Pocket FM updates itself over MIDI: the install page (web/install/) sends a new firmware in pieces, and the pad
// copies it over itself only once all of it is in and checks out.
//
// The bytes are the same file the bootloader takes over USB (DFU alt 0): the application's app area, plain, directory
// first. The pad stores it in free flash below the VM ("staging", at the top of the free space, clear of the running
// firmware), enciphered for where it will finally live with the chip's own key, so that it can be copied there as it is.
// Every piece is read back as soon as it is written; at the end the whole of it must have the CRC32 the page announced,
// and be an app area the bootloader will start (the same checks as fw/boot/boot.c's app_valid and app_intact). Only
// then does smcpad_flash_copy_and_reset() (the base's core: RAM code, interrupts off) copy it over the application and
// restart. Losing power during that copy leaves an application the bootloader refuses: it then waits in update mode,
// and the page can still flash the pad over USB. Nothing here touches the bootloader or sector 0.
//
// The SFC cipher (base host/jlimage.py sfc_cipher): each 32-byte block of flash at offset a (from 0x1000) is XORed with
// the JieLi ENC stream keyed chip_key ^ ((a - 0x1000) >> 2). The CPU reads flash below the VM through it, so reading
// back what we wrote shows (stored ^ stream at the staging address); taking the stream for the final address out as
// well gives the plain bytes again, whatever the key: a wrong key would not read back, and nothing would be copied.
#pragma once
#include <stdint.h>
#include <string.h>

namespace fwupdate {

const uint32_t APP = 0x9000;                    // the application's app area (the bootloader's APP_DIR)
const uint32_t VM = 0x71000;                    // where the free flash ends (both directories declare the VM here)
const uint32_t SECTOR = 0x1000, PAGE = 256;
const uint32_t CHUNK = 512;                     // plain bytes in one piece; offsets are multiples of it
const uint32_t ENTRY = 0x1E08120;               // the application's entry point, in its directory
const uint8_t PROTOCOL = 1;                     // of these commands, in the answer to 10

// What the pad provides. erase / program: 0 when done. read: as the CPU sees the flash (deciphered below the VM).
struct Flash {
  int (*erase)(uint32_t addr);                  // the 4 KB sector at addr
  int (*program)(uint32_t addr, const uint8_t *data, uint32_t len);   // within one 256-byte page; data in RAM
  void (*read)(uint32_t addr, uint8_t *data, uint32_t len);
  uint16_t key;                                 // the chip's SFC key (the SDK's boot_info, from the uboot)
};

// The ENC stream over `len` bytes of flash from `addr` (a multiple of 32), XORed into buf.
inline void cipher(uint8_t *buf, uint32_t len, uint32_t addr, uint16_t key) {
  for (uint32_t i = 0; i < len; i += 32) {
    uint32_t k = (key ^ ((addr + i - 0x1000) >> 2)) & 0xFFFF;
    for (uint32_t j = i; j < len && j < i + 32; j++) {
      buf[j] ^= k & 0xFF;
      k = ((k << 1) ^ (k & 0x8000 ? 0x1021 : 0)) & 0xFFFF;
    }
  }
}

inline uint32_t crc32(uint32_t crc, const uint8_t *p, uint32_t n) {
  crc = ~crc;
  while (n--) {
    crc ^= *p++;
    for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1)));
  }
  return ~crc;
}

inline uint16_t crc16(uint16_t crc, const uint8_t *p, uint32_t n) {     // JieLi: CCITT, init 0, not reflected
  while (n--) {
    crc ^= (uint16_t)(*p++ << 8);
    for (int k = 0; k < 8; k++) crc = crc & 0x8000 ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
  }
  return crc;
}

inline uint32_t rd32(const uint8_t *p) { return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; }
inline uint32_t roundUp(uint32_t n) { return (n + SECTOR - 1) & ~(SECTOR - 1); }

// MIDI data bytes are 7 bits: 7 bytes go as 8, the first holding their top bits (bit i: byte i).
inline uint32_t packedSize(uint32_t n) { return n / 7 * 8 + (n % 7 ? n % 7 + 1 : 0); }
inline uint32_t unpack(const uint8_t *in, uint32_t n, uint8_t *out) {
  uint32_t o = 0;
  for (uint32_t i = 0; i < n; i += 8) {
    uint8_t top = in[i];
    for (uint32_t j = 1; j < 8 && i + j < n; j++) out[o++] = (uint8_t)(in[i + j] | ((top >> (j - 1)) & 1) << 7);
  }
  return o;
}
inline uint32_t pack(const uint8_t *in, uint32_t n, uint8_t *out) {
  uint32_t o = 0;
  for (uint32_t i = 0; i < n; i += 7) {
    uint32_t t = o++;
    out[t] = 0;
    for (uint32_t j = 0; j < 7 && i + j < n; j++) {
      out[t] |= (uint8_t)((in[i + j] >> 7) << j);
      out[o++] = in[i + j] & 0x7F;
    }
  }
  return o;
}
// numbers as 7-bit groups, lowest first
inline uint32_t get7(const uint8_t *p, int n) { uint32_t v = 0; for (int i = n - 1; i >= 0; i--) v = v << 7 | (p[i] & 0x7F); return v; }
inline void put7(uint8_t *p, uint32_t v, int n) { for (int i = 0; i < n; i++, v >>= 7) p[i] = v & 0x7F; }

enum Result : uint8_t { OK = 1, REFUSED = 0, BAD_SIZE = 2, ERASE = 3, WRITE = 4, READ_BACK = 5, ORDER = 6, CRC = 7, NOT_AN_APP = 8, IDLE = 9 };

class Updater {
public:
  explicit Updater(const Flash &f) : f(f) {}

  // The running firmware's app area size (its directory), to keep staging clear of it.
  uint32_t current() const {
    uint8_t d[32];
    f.read(APP, d, sizeof d);
    uint32_t n = rd32(d + 8);
    return n > 0x120 && n < VM - APP ? n : VM - APP;   // unreadable: leave no room rather than overwrite it
  }
  uint32_t largest() const { return VM - roundUp(APP + current()); }

  // 11: a new firmware of `size` bytes with this CRC32: the staging area is erased for it.
  Result begin(uint32_t size, uint32_t crc) {
    active = ready = false;
    if (size <= 0x120 || size > largest()) return BAD_SIZE;
    staging = VM - roundUp(size);
    for (uint32_t a = staging; a < VM; a += SECTOR)
      if (f.erase(a)) return ERASE;
    this->size = size;
    want = crc;
    next = last = 0;
    active = true;
    return OK;
  }

  // 12: the piece at `offset` (a multiple of CHUNK; the last one may be shorter). The one before again is
  // acknowledged without writing (its answer was lost); any other order is refused.
  Result piece(uint32_t offset, const uint8_t *data, uint32_t len) {
    if (!active) return IDLE;
    if (next && offset == last && offset + len == next) return OK;
    if (offset != next || !len || len > CHUNK || offset + len > size || (len < CHUNK && offset + len != size)) return ORDER;
    memcpy(buf, data, len);
    cipher(buf, len, APP + offset, f.key);                      // as it will be stored at its final place
    for (uint32_t done = 0; done < len;) {
      uint32_t a = staging + offset + done, n = PAGE - (a & (PAGE - 1));
      if (n > len - done) n = len - done;
      if (f.program(a, buf + done, n)) { active = false; return WRITE; }
      done += n;
    }
    f.read(staging + offset, buf, len);                         // stored ^ stream(staging)
    cipher(buf, len, staging + offset, f.key);                  // -> stored
    cipher(buf, len, APP + offset, f.key);                      // -> plain
    if (memcmp(buf, data, len)) { active = false; return READ_BACK; }
    last = offset;
    next = offset + len;
    return OK;
  }

  uint32_t received() const { return active ? next : 0; }
  uint32_t total() const { return active ? size : 0; }

  // 13: all of it in, its CRC32 as announced, and an app area the bootloader starts. Then apply() may copy it.
  Result finish() {
    if (!active) return IDLE;
    if (next != size) return ORDER;
    uint32_t crc = 0;
    uint16_t data = 0;
    uint8_t head[32];
    for (uint32_t o = 0; o < size; o += CHUNK) {
      uint32_t n = size - o < CHUNK ? size - o : CHUNK;
      plain(o, buf, n);
      crc = crc32(crc, buf, n);
      if (!o) memcpy(head, buf, 32);
      data = crc16(data, o ? buf : buf + 0x20, o ? n : n - 0x20);
    }
    if (crc != want) { active = false; return CRC; }
    if (crc16(0, head + 2, 30) != (head[0] | head[1] << 8) || rd32(head + 4) != ENTRY || rd32(head + 8) != size ||
        data != (head[2] | head[3] << 8)) { active = false; return NOT_AN_APP; }
    ready = true;
    return OK;
  }

  // Forgets an update that stopped coming in: the next piece gets IDLE, as after a restart. The staging area stays
  // as it is (begin erases it again).
  void abandon() { active = ready = false; }

  bool readyToApply() const { return active && ready; }
  // what smcpad_flash_copy_and_reset() takes: destination, source, length, how much to erase
  uint32_t source() const { return staging; }
  uint32_t length() const { return size; }
  uint32_t eraseLength() const { return roundUp(size); }

private:
  void plain(uint32_t offset, uint8_t *out, uint32_t n) {
    f.read(staging + offset, out, n);
    cipher(out, n, staging + offset, f.key);
    cipher(out, n, APP + offset, f.key);
  }
  const Flash &f;
  uint8_t buf[CHUNK];
  uint32_t staging = 0, size = 0, want = 0, next = 0, last = 0;
  bool active = false, ready = false;
};

}  // namespace fwupdate
