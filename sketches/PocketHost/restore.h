// Pocket Pad FM-1 puts the factory firmware back, from a backup of the factory firmware: the install page sends the
// factory app area out of the backup and the restore installer (fw/restore/), the pad stores and checks them, then hands
// over to the installer. The layout, the steps and where a power cut matters: restore_format.h.
//
// The backup need not be this pad's own. What is this pad's alone (Bluetooth, calibration: 0x75000 on) is never written,
// and the factory firmware is the same on every pad of a model. What must match is where that firmware keeps the pad's
// data: the backup's directory must place each data area (BTIF, EXIF, USRFLASH, USRTRIM) where this pad's does, as the
// bootloader's directory at 0x1000 records it (the install copied it from the factory's), and its VM must stay clear of
// them. The M-VAVE and the Donner builds place them differently.
//
// Everything the page sends is plain, as for an update (update.h); the pad stores it enciphered for where it will finally
// sit, 0x1000 on, so that the installer and the chip's loader find it as they expect. Every piece is read back at once.
// Nothing outside the staging is written until go(): it checks both parts again, copies the bootloader's slot aside,
// writes the header, then the installer over the bootloader's first sector(s), each read back. If that last write does
// not read back, the bootloader's sector(s) are put back from the copy and Pocket Pad FM-1 goes on as before.
#pragma once
#include "update.h"
#include "restore_format.h"

namespace fwrestore {

using fwupdate::Flash;
using fwupdate::CHUNK;
using fwupdate::PAGE;
using fwupdate::SECTOR;
using fwupdate::cipher;
using fwupdate::crc32;
using fwupdate::crc16;
using fwupdate::rd32;

const uint32_t DATA = RESTORE_ERASE_END, DATA_SECTORS = (0x80000 - RESTORE_ERASE_END) / SECTOR;   // the pad's own data
enum Part : uint8_t { IMAGE = 1, INSTALLER = 2 };

// The answers: 1 done; 2..9 as update.h's Result; the rest the restore's own.
enum Result : uint8_t {
  OK = 1, REFUSED = 0, BAD_SIZE = 2, ERASE = 3, WRITE = 4, READ_BACK = 5, ORDER = 6, CRC = 7, NOT_AN_APP = 8, IDLE = 9,
  NO_ROOM = 10,        // this firmware is too big: it reaches into the staging
  NOT_FACTORY = 11,    // the image is an app area, but not laid out as the factory firmware
  NOT_INSTALLER = 12,  // the installer is not the one this firmware hands over to
  SAVE = 13,           // the copy of the bootloader's slot, or the header, did not read back
  HANDOVER = 14,       // the installer did not read back at 0x1000; the bootloader was put back: nothing changed
  LOST = 15,           // ... and putting the bootloader back did not read back either: keep the pad powered, try again
  LAYOUT = 16,         // the image keeps the pad's data elsewhere than this pad has it (another model's firmware)
};

class Restorer {
public:
  explicit Restorer(const Flash &f) : f(f) {}

  // Room for the staging: the running firmware (directory at fwupdate::APP) must end below it.
  bool room() const {
    uint8_t d[32];
    f.read(fwupdate::APP, d, sizeof d);
    uint32_t n = rd32(d + 8);
    return n > 0x120 && fwupdate::APP + n <= RESTORE_LOW;
  }

  // CRC32 of each sector of the pad's own data, which the restore never touches. For information only: a backup of
  // another pad of the same model has other data there, and does as well.
  void dataCrcs(uint32_t *out) const {
    for (uint32_t s = 0; s < DATA_SECTORS; s++) {
      uint32_t c = 0;
      for (uint32_t o = 0; o < SECTOR; o += CHUNK) {
        f.read(DATA + s * SECTOR + o, buf, CHUNK);                // (above the VM: read as stored)
        c = crc32(c, buf, CHUNK);
      }
      out[s] = c;
    }
  }

  // 15: a part of `size` bytes with this CRC32 (of the plain bytes): its staging is erased for it.
  Result begin(uint8_t part, uint32_t size, uint32_t crc) {
    if (part != IMAGE && part != INSTALLER) return REFUSED;
    Job &j = job(part);
    j = Job();
    armed = false;
    if (!room()) return NO_ROOM;
    if (part == IMAGE ? size != RESTORE_IMAGE_LEN : size <= RESTORE_DIR_LEN || size > RESTORE_INST_MAX) return BAD_SIZE;
    uint32_t base = staging(part);
    for (uint32_t a = base; a < base + roundUp(size); a += SECTOR)
      if (f.erase(a)) return ERASE;
    j.size = size;
    j.want = crc;
    j.active = true;
    return OK;
  }

  // 16: the piece of a part at `offset` (a multiple of CHUNK; the last one may be shorter). As update.h: the one before
  // again is acknowledged without writing, any other order is refused.
  Result piece(uint8_t part, uint32_t offset, const uint8_t *data, uint32_t len) {
    if (part != IMAGE && part != INSTALLER) return REFUSED;
    Job &j = job(part);
    if (!j.active) return IDLE;
    if (j.next && offset == j.last && offset + len == j.next) return OK;
    if (offset != j.next || !len || len > CHUNK || offset + len > j.size || (len < CHUNK && offset + len != j.size))
      return ORDER;
    if (part == IMAGE && !offset && len >= RESTORE_DIR_LEN && layout(data) == LAYOUT) {
      j.active = false;                                            // another model's: refused at once (go() checks all)
      return LAYOUT;
    }
    uint32_t at = staging(part) + offset;
    memcpy(buf, data, len);
    cipher(buf, len, RESTORE_DEST + offset, f.key);                // as it will sit at 0x1000 on
    if (!program(at, buf, len)) { j.active = false; return WRITE; }
    plain(part, offset, buf, len);
    if (memcmp(buf, data, len)) { j.active = false; return READ_BACK; }
    j.last = offset;
    j.next = offset + len;
    return OK;
  }

  // 17: both parts in, and as announced; the factory image laid out as the factory firmware, the installer the one this
  // firmware knows. Then the bootloader's slot is copied aside, the header written, and the installer written over the
  // bootloader's first sector(s). OK: restart now, and the installer takes it from there.
  Result go() {
    armed = false;
    Job &im = job(IMAGE), &in = job(INSTALLER);
    if (!im.active || !in.active) return IDLE;
    if (im.next != im.size || in.next != in.size) return ORDER;
    if (!room()) return NO_ROOM;
    uint32_t imageCrc, instCrc, backCrc;
    Result r = check(IMAGE, imageCrc);
    if (r == OK) r = check(INSTALLER, instCrc);
    if (r != OK) { im.active = in.active = false; return r; }

    // the bootloader's slot aside, as stored
    for (uint32_t a = RESTORE_BACK; a < RESTORE_BACK + RESTORE_SLOT_LEN; a += SECTOR)
      if (f.erase(a)) return ERASE;
    if (!copyStored(RESTORE_BACK, RESTORE_DEST, RESTORE_SLOT_LEN)) return SAVE;
    backCrc = storedCrc(RESTORE_BACK, RESTORE_SLOT_LEN);

    restore_header h = { RESTORE_MAGIC, RESTORE_VERSION, f.key, RESTORE_IMAGE_LEN, imageCrc, in.size, instCrc, backCrc, 0 };
    h.hdr_crc32 = crc32(0, (const uint8_t *)&h, 32);
    uint8_t hb[sizeof h], check[sizeof h];
    memcpy(hb, &h, sizeof h);
    if (f.erase(RESTORE_HDR) || !program(RESTORE_HDR, hb, sizeof hb)) return SAVE;
    f.read(RESTORE_HDR, check, sizeof check);
    cipher(check, sizeof check, RESTORE_HDR, f.key);               // (stored as it is: the installer reads it raw)
    if (memcmp(check, hb, sizeof hb)) return SAVE;

    // the installer over the bootloader's first sector(s): the one step outside the staging
    for (uint32_t o = 0; o < roundUp(in.size); o += SECTOR) {
      if (handOver(RESTORE_DEST + o, RESTORE_INST + o)) continue;
      for (uint32_t back = 0; back <= o; back += SECTOR)           // put back what was replaced
        if (!handOver(RESTORE_DEST + back, RESTORE_BACK + back)) return LOST;
      return HANDOVER;
    }
    armed = true;
    return OK;
  }

  bool readyToRestart() const { return armed; }
  void abandon() { job(IMAGE) = Job(); job(INSTALLER) = Job(); armed = false; }
  uint32_t received(uint8_t part) { return part == IMAGE || part == INSTALLER ? job(part).next : 0; }

private:
  struct Job { uint32_t size = 0, want = 0, next = 0, last = 0; bool active = false; };

  static uint32_t roundUp(uint32_t n) { return (n + SECTOR - 1) & ~(SECTOR - 1); }
  static uint32_t staging(uint8_t part) { return part == IMAGE ? RESTORE_IMAGE : RESTORE_INST; }
  Job &job(uint8_t part) { return part == IMAGE ? image : installer; }

  bool program(uint32_t addr, const uint8_t *data, uint32_t len) {
    for (uint32_t done = 0; done < len;) {
      uint32_t a = addr + done, n = PAGE - (a & (PAGE - 1));
      if (n > len - done) n = len - done;
      if (f.program(a, data + done, n)) return false;
      done += n;
    }
    return true;
  }
  // the CPU reads flash below the VM through the cipher keyed for where it reads: as stored, then as plain for 0x1000 on
  void stored(uint32_t addr, uint8_t *out, uint32_t n) const { f.read(addr, out, n); cipher(out, n, addr, f.key); }
  void plain(uint8_t part, uint32_t offset, uint8_t *out, uint32_t n) const {
    stored(staging(part) + offset, out, n);
    cipher(out, n, RESTORE_DEST + offset, f.key);
  }
  uint32_t storedCrc(uint32_t addr, uint32_t len) const {
    uint32_t c = 0;
    for (uint32_t o = 0; o < len; o += CHUNK) {
      uint32_t n = len - o < CHUNK ? len - o : CHUNK;
      stored(addr + o, buf, n);
      c = crc32(c, buf, n);
    }
    return c;
  }
  // len bytes as stored at src to dst (erased), page by page, each read back
  bool copyStored(uint32_t dst, uint32_t src, uint32_t len) {
    uint8_t back[PAGE];
    for (uint32_t o = 0; o < len; o += PAGE) {
      stored(src + o, buf, PAGE);
      if (!program(dst + o, buf, PAGE)) return false;
      stored(dst + o, back, PAGE);
      if (memcmp(back, buf, PAGE)) return false;
    }
    return true;
  }
  // one sector as stored at src over the sector at dst; three tries
  bool handOver(uint32_t dst, uint32_t src) {
    for (int tries = 0; tries < 3; tries++)
      if (!f.erase(dst) && copyStored(dst, src, SECTOR)) return true;
    return false;
  }

  // a part as sent: its CRC32, then an app area for 0x1000 (with the factory VM, or the installer's tag); `crc` gets the
  // CRC32 of the part as stored, for the header
  Result check(uint8_t part, uint32_t &storedCrc32) {
    const Job &j = job(part);
    const size_t T = sizeof RESTORE_TAG - 1;
    uint32_t crc = 0, size = 0;
    uint16_t data = 0;
    uint8_t dir[RESTORE_DIR_LEN], tail[T] = { 0 };
    bool tagged = false;
    storedCrc32 = storedCrc(staging(part), j.size);
    for (uint32_t o = 0; o < j.size; o += CHUNK) {
      uint32_t n = j.size - o < CHUNK ? j.size - o : CHUNK;
      plain(part, o, buf, n);
      crc = crc32(crc, buf, n);
      if (!o) {
        memcpy(dir, buf, sizeof dir);
        size = rd32(dir + RESTORE_E_SIZE);
        if (size <= RESTORE_DIR_LEN || size > j.size) size = 0;
      }
      if (o < size) data = crc16(data, buf + (o ? 0 : 0x20), (size - o < n ? size - o : n) - (o ? 0 : 0x20));
      for (uint32_t i = 0; part == INSTALLER && i < n && !tagged; i++) {   // the installer's tag, across pieces
        memmove(tail, tail + 1, T - 1);
        tail[T - 1] = buf[i];
        tagged = !memcmp(tail, RESTORE_TAG, T);
      }
    }
    if (crc != j.want) return CRC;
    if (!size || crc16(0, dir + 2, 30) != (dir[0] | dir[1] << 8) || rd32(dir + RESTORE_E_OFFSET) != RESTORE_ENTRY ||
        data != (dir[2] | dir[3] << 8))
      return NOT_AN_APP;
    if (part == INSTALLER) return tagged ? OK : NOT_INSTALLER;
    for (uint32_t i = 3; i < RESTORE_DIR_LEN / 32; i++) {
      const uint8_t *e = dir + 32 * i;
      if (memcmp(e + RESTORE_E_NAME, "VM\0", 3)) continue;
      bool ok = crc16(0, e + 2, 30) == (e[0] | e[1] << 8) && RESTORE_DEST + rd32(e + RESTORE_E_OFFSET) == RESTORE_VM;
      return ok ? layout(dir) : NOT_FACTORY;
    }
    return NOT_FACTORY;
  }

  // The image's directory against this pad's (the bootloader's at 0x1000, read plain): every data area of the pad's is in
  // the image's, at the same place and size, and the image's VM overlaps none of them. Offsets are flash addresses.
  static bool valid(const uint8_t *e) { return crc16(0, e + 2, 30) == (e[0] | e[1] << 8); }
  static bool named(const uint8_t *e, const char *n) { return !strncmp((const char *)e + RESTORE_E_NAME, n, 12); }
  static const uint8_t *entry(const uint8_t *dir, const char *n) {
    for (uint32_t i = 3; i < RESTORE_DIR_LEN / 32; i++)
      if (valid(dir + 32 * i) && named(dir + 32 * i, n)) return dir + 32 * i;
    return nullptr;
  }
  Result layout(const uint8_t *image) const {
    uint8_t pad[RESTORE_DIR_LEN];
    stored(RESTORE_DEST, pad, sizeof pad);
    cipher(pad, sizeof pad, RESTORE_DEST, f.key);
    const uint8_t *vm = entry(image, "VM");
    if (!vm) return NOT_FACTORY;
    uint32_t vmFrom = rd32(vm + RESTORE_E_OFFSET), vmTo = vmFrom + rd32(vm + RESTORE_E_SIZE);
    int areas = 0;
    for (uint32_t i = 3; i < RESTORE_DIR_LEN / 32; i++) {
      const uint8_t *e = pad + 32 * i;
      uint8_t c0 = e[RESTORE_E_NAME];
      if (!valid(e) || !c0 || c0 == 0xFF || named(e, "VM") || named(e, "PRCT")) continue;   // (an unused entry)
      char n[13] = { 0 };
      memcpy(n, e + RESTORE_E_NAME, 12);
      const uint8_t *m = entry(image, n);
      uint32_t from = rd32(e + RESTORE_E_OFFSET), to = from + rd32(e + RESTORE_E_SIZE);
      if (!m || rd32(m + RESTORE_E_OFFSET) != from || rd32(m + RESTORE_E_SIZE) != to - from) return LAYOUT;
      if (vmFrom < to && from < vmTo) return LAYOUT;
      areas++;
    }
    return areas ? OK : LAYOUT;                                    // (a directory with no data areas tells nothing)
  }

  const Flash &f;
  mutable uint8_t buf[CHUNK];
  Job image, installer;
  bool armed = false;
};

}  // namespace fwrestore
