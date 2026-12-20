/* Pocket Pad FM-1's restore installer: puts the factory firmware back from what the firmware staged in free flash
 * (sketches/PocketHost/restore.h, restore_format.h). It is an app area at 0x1000: the firmware wrote it over the first
 * sector(s) of the bootloader, and the chip's loader runs it at every start until it is done.
 *
 *   1. Check the header and the factory image: CRC32 as stored, and an app area for 0x1000 whose directory and data
 *      CRCs hold, with its VM where the factory firmware has it.
 *      Anything wrong: put the bootloader's slot back from RESTORE_BACK (if that copy holds up) and restart. The
 *      bootloader then starts Pocket Pad FM-1 again, or waits in update mode if that was damaged.
 *   2. Write the factory image to its place, behind our own sector(s). A power cut: we start again at 1.
 *   3. Empty the free flash that is not staging (the factory VM is empty), then write the factory image's first
 *      sector(s) over ourselves -- the window in which a power cut leaves a pad that needs the chip's ROM download mode --
 *      then empty the staging and restart: the factory firmware.
 *
 * Sector 0 and the pad's own data above RESTORE_ERASE_END are never written. Built with the base's flash.c and jlfs.c
 * (fw/boot: raw SPI with the SFC parked, everything from RAM), as its fw/boot/install.c is, whose start-up this shares.
 * tools/build_base.sh builds it; tests/restore_test.cpp runs it against a simulated flash with power cuts.
 */
#include <string.h>
#include "boot.h"
#include "restore_format.h"

#ifndef RESTORE_TEST
#define CRUMB               (*(volatile u32 *)0x31AD0u)     /* as install.c: how far the last run got */

extern u32 ram_load[], ram_begin[], ram_end[], bss_begin[], bss_end[], stack_top[];
void restore_main(u32 chip_key);

/* what the firmware looks for before it hands over to us */
__attribute__((section(".start"), used)) const char restore_tag[] = RESTORE_TAG;

__attribute__((section(".start"), naked, noreturn, noinline))
static void switch_stack(u32 chip_key, u32 sp_top)
{
    __asm__ volatile("sp = r1\n\t"
                     "ssp = r1\n\t"
                     "goto restore_start");
}

__attribute__((section(".start"), used, noreturn, noinline))
void restore_start(u32 chip_key)
{
    volatile u32 *src = ram_load, *dst = ram_begin;

    CRUMB = 0xC0DE1002;
    while (dst < ram_end) {
        *dst++ = *src++;
    }
    for (dst = bss_begin; dst < bss_end; ) {
        *dst++ = 0;
    }
    CRUMB = 0xC0DE1003;
    void (*volatile ram_main)(u32) = restore_main;
    ram_main(chip_key);
    for (;;) {
    }
}

/* Entry point: r0 = BOOT_DEVICE_INFO * from the chip's loader; the chip key is at +12. */
__attribute__((section(".start.entry"), used, noreturn))
void restore_entry(u8 *info)
{
    CRUMB = 0xC0DE1001;
    switch_stack(info[12] | info[13] << 8, (u32)stack_top);
}

static __attribute__((noreturn)) void restart(void)
{
    ROM_CHIP_RESET(0, 0);
    for (;;) {
    }
}

static __attribute__((noreturn)) void halt(void)
{
    for (;;) {                              /* nothing safe left to do: keep still until the power goes */
        wdt_kick();
    }
}
#else
void restore_restart(void) __attribute__((noreturn));   /* tests/restore_test.cpp */
void restore_halt(void) __attribute__((noreturn));
#define restart restore_restart
#define halt restore_halt
#undef ROM_IRQ_DISABLE
#define ROM_IRQ_DISABLE() ((void)0)
#endif

/* ------------------------------------------------------------------------- RAM part */

static u32 key;
static struct restore_header h;
static u8 buf[SECTOR_SIZE] __attribute__((aligned(4)));
static u8 page[PAGE_SIZE] __attribute__((aligned(4)));

static u32 rd16(const u8 *p)
{
    return p[0] | p[1] << 8;
}

/* CRC32 of len bytes of flash as stored. */
static int stored_crc32(u32 addr, u32 len, u32 *crc)
{
    return flash_crc32(addr, len, crc);
}

/* The app area stored at `src`, enciphered for `dest`: its directory CRC, entry point and data CRC. Its size, 0 when
 * it does not hold up. With `vm`, also its VM entry at that address. */
static u32 staged_area(u32 src, u32 dest, u32 max, u32 vm)
{
    u8 dir[RESTORE_DIR_LEN];
    u32 size, found = !vm;
    u16 crc = 0;

    if (flash_read(src, dir, sizeof(dir))) {
        return 0;
    }
    sfc_cipher(dir, sizeof(dir), dest, key);
    size = rd32(dir + RESTORE_E_SIZE);
    if (crc16_update(0, dir + 2, 30) != rd16(dir) || rd32(dir + RESTORE_E_OFFSET) != RESTORE_ENTRY ||
        size <= RESTORE_DIR_LEN || size > max) {
        return 0;
    }
    for (u32 i = 3; vm && i < RESTORE_DIR_LEN / 32; i++) {
        const u8 *e = dir + 32 * i;

        if (!memcmp(e + RESTORE_E_NAME, "VM\0", 3)) {
            found = crc16_update(0, e + 2, 30) == rd16(e) && dest + rd32(e + RESTORE_E_OFFSET) == vm;
            break;
        }
    }
    if (!found) {
        return 0;
    }
    for (u32 a = 0x20; a < size; a += PAGE_SIZE) {
        u32 n = size - a < PAGE_SIZE ? size - a : PAGE_SIZE;

        if (flash_read(src + a, page, n)) {
            return 0;
        }
        sfc_cipher(page, n, dest + a, key);   /* 32-byte blocks line up past the first entry */
        crc = crc16_update(crc, page, n);
        wdt_kick();
    }
    return crc == rd16(dir + RESTORE_E_DATA_CRC) ? size : 0;
}

static int header_ok(void)
{
    u32 crc;

    if (flash_read(RESTORE_HDR, (u8 *)&h, sizeof(h)) || h.magic != RESTORE_MAGIC || h.version != RESTORE_VERSION ||
        crc32_update(0, (const u8 *)&h, 32) != h.hdr_crc32 || h.key != key || h.image_len != RESTORE_IMAGE_LEN ||
        h.inst_len <= RESTORE_DIR_LEN || h.inst_len > RESTORE_INST_MAX) {
        return 0;
    }
    return !stored_crc32(RESTORE_IMAGE, RESTORE_IMAGE_LEN, &crc) && crc == h.image_crc32 &&
           staged_area(RESTORE_IMAGE, RESTORE_DEST, RESTORE_IMAGE_LEN, RESTORE_VM);
}

/* Does the sector at addr hold exactly `data`? */
static int sector_is(u32 addr, const u8 *data)
{
    for (u32 a = 0; a < SECTOR_SIZE; a += PAGE_SIZE) {
        if (flash_read(addr + a, page, PAGE_SIZE) || memcmp(page, data + a, PAGE_SIZE)) {
            return 0;
        }
    }
    return 1;
}

/* The sector at src, as stored, to dst (unless it is there already). A failure restarts: everything is done again. */
static void put(u32 dst, u32 src)
{
    if (flash_read(src, buf, SECTOR_SIZE)) {
        restart();
    }
    if (!sector_is(dst, buf) && flash_write_sector(dst, buf, SECTOR_SIZE)) {
        restart();
    }
    wdt_kick();
}

static void empty(u32 from, u32 to)
{
    memset(buf, 0xFF, SECTOR_SIZE);
    for (u32 a = from; a < to; a += SECTOR_SIZE) {
        if (!sector_is(a, buf) && flash_erase_sector(a)) {
            restart();
        }
        wdt_kick();
    }
}

/* Something is wrong with what was staged: the bootloader's slot back as it was, if the copy of it holds up. */
static __attribute__((noreturn)) void roll_back(void)
{
    u32 crc;

    if (h.magic == RESTORE_MAGIC && crc32_update(0, (const u8 *)&h, 32) == h.hdr_crc32 &&
        !stored_crc32(RESTORE_BACK, RESTORE_SLOT_LEN, &crc) && crc == h.back_crc32) {
        /* (the header names the copy's CRC; without a header the copy must at least start a bootloader) */
    } else if (!staged_area(RESTORE_BACK, RESTORE_DEST, RESTORE_SLOT_LEN, 0)) {
        halt();
    }
    for (u32 o = 0; o < RESTORE_SLOT_LEN; o += SECTOR_SIZE) {
        put(RESTORE_DEST + o, RESTORE_BACK + o);
    }
    restart();
}

void restore_main(u32 chip_key)
{
    ROM_IRQ_DISABLE();
    wdt_kick();
    key = chip_key;
    memset(&h, 0, sizeof(h));
    if (flash_begin()) {
        restart();
    }
    flash_unprotect();                      /* (as install.c; ours does not protect, a firmware may) */

    /* 1. what was staged */
    if (!header_ok()) {
        roll_back();
    }
    u32 own_end = RESTORE_DEST + ((h.inst_len + SECTOR_SIZE - 1) & ~(SECTOR_SIZE - 1));

    /* 2. the factory firmware behind us */
    for (u32 a = own_end; a < RESTORE_DEST + RESTORE_IMAGE_LEN; a += SECTOR_SIZE) {
        put(a, RESTORE_IMAGE + (a - RESTORE_DEST));
    }

    /* 3. the free flash that is not staging, then ourselves, then the staging */
    empty(RESTORE_VM, RESTORE_IMAGE);
    empty(RESTORE_HDR + SECTOR_SIZE, RESTORE_ERASE_END);
    for (u32 a = RESTORE_DEST; a < own_end; a += SECTOR_SIZE) {
        put(a, RESTORE_IMAGE + (a - RESTORE_DEST));
    }
    empty(RESTORE_IMAGE, RESTORE_HDR + SECTOR_SIZE);
    restart();
}
