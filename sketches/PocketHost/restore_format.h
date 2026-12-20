/* Putting the factory firmware back: what the firmware (restore.h) and the installer it hands over to (fw/restore/restore.c)
 * agree on. Plain C, so that both, and the tests, take it from here.
 *
 * A factory pad's flash: sector 0 (the chip's second-stage loader and the pointer to the app area, which says 0x1000),
 * the factory firmware's app area 0x1000..0x25000, its VM from 0x25000 (its settings in the first sector, the rest empty
 * up to 0x75000 and beyond), then the pad's own data (Bluetooth, calibration). The directory's offsets are flash
 * addresses. Pocket Pad FM-1's install changed only 0x1000..0x75000: the bootloader at 0x1000, the
 * firmware at 0x9000, its settings at 0x71000. Sector 0 still points at 0x1000. So the factory firmware comes back by
 * writing 0x1000..0x26000 from the backup and emptying 0x26000..0x75000; sector 0 and the pad's data are never written.
 *
 * The firmware stores, in free flash below its settings, all as the bytes will sit in the flash at their final place
 * (enciphered for it with the chip's key):
 *   RESTORE_IMAGE   the factory app area, 0x1000..0x26000 of the backup
 *   RESTORE_INST    the installer, an app area for 0x1000
 *   RESTORE_BACK    a copy of the bootloader's slot 0x1000..0x9000, to put back if the installer finds anything wrong
 *   RESTORE_HDR     struct restore_header: lengths and CRC32s of the above, as stored
 * then writes the installer over the first sector(s) of the bootloader and restarts. The chip's loader runs whatever is
 * at 0x1000: now the installer, which writes the factory firmware behind itself, empties the free flash, replaces its own
 * sector(s) last, empties the staging and restarts into the factory firmware. A power cut makes it start over, except
 * while the sector(s) at 0x1000 are being written: twice, tens of milliseconds each.
 */
#ifndef RESTORE_FORMAT_H
#define RESTORE_FORMAT_H

#include <stdint.h>

#define RESTORE_SECTOR      0x1000u
#define RESTORE_DEST        0x1000u     /* the factory app area, the bootloader's slot and the installer's */
#define RESTORE_IMAGE_LEN   0x25000u    /* the app area and the factory VM's first sector (its settings), 0x1000..0x26000 */
#define RESTORE_VM          0x26000u    /* RESTORE_DEST + the factory VM entry's offset (0x25000); empty from here on */
#define RESTORE_ERASE_END   0x75000u    /* above it the pad's own data: never written */
#define RESTORE_SLOT_LEN    0x8000u     /* the bootloader's slot, 0x1000..0x9000 */
#define RESTORE_INST_MAX    0x2000u     /* the installer: at most two sectors */
#define RESTORE_ENTRY       0x1E00120u  /* the entry point of an app area at 0x1000 (factory, bootloader, installer) */

#define RESTORE_IMAGE       0x41000u    /* the staging, below the settings (0x71000) */
#define RESTORE_INST        0x66000u
#define RESTORE_BACK        0x68000u
#define RESTORE_HDR         0x70000u
#define RESTORE_LOW         RESTORE_IMAGE   /* the running firmware must end below this */

#define RESTORE_MAGIC       0x52465050u /* "PPFR" */
#define RESTORE_VERSION     1u
#define RESTORE_TAG         "PPFR installer 1"  /* in the installer's code: the firmware takes no other */

struct restore_header {
    uint32_t magic;             /* RESTORE_MAGIC */
    uint32_t version;           /* RESTORE_VERSION */
    uint32_t key;               /* the chip key everything was enciphered with */
    uint32_t image_len;         /* RESTORE_IMAGE_LEN */
    uint32_t image_crc32;       /* of RESTORE_IMAGE, as stored */
    uint32_t inst_len;          /* the installer area's size: its sectors at 0x1000 are replaced last */
    uint32_t inst_crc32;        /* of RESTORE_INST, inst_len bytes as stored */
    uint32_t back_crc32;        /* of RESTORE_BACK, RESTORE_SLOT_LEN bytes as stored */
    uint32_t hdr_crc32;         /* of the 32 bytes above */
};

/* The 32-byte entries of a JieLi app area's directory, as far as the restore looks at them. */
#define RESTORE_DIR_LEN     0x120u      /* 9 entries */
#define RESTORE_E_HDR_CRC   0           /* CRC16 of bytes 2..31 */
#define RESTORE_E_DATA_CRC  2
#define RESTORE_E_OFFSET    4
#define RESTORE_E_SIZE      8
#define RESTORE_E_NAME      16

#endif
