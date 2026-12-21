/* Pocket Pad FM-1's flash loader for the BR25's ROM download mode (USB 4C4A:2542, "BR25 UBOOT1.00").
 *
 * The ROM's download mode is a USB mass-storage device that takes three vendor commands of its own (in the SCSI
 * command block, after a two-byte opcode): FB06 writes RAM, FD07 reads it, FB08 jumps. On FB08 the ROM calls the code
 * with r0 = its argument list -- [0] msd_mcu2usb(buf, len), [1] msd_usb2mcu(buf, len), [2] &hook_usb_scsi -- and,
 * once it returns, calls the hook with every command block that arrives (r0 = the CBW, r1 = 16 bytes of scratch); a
 * hook that returns non-zero has handled the command, and the ROM sends the status. M-Flasher uploads this loader with
 * FB06 and starts it with FB08; the loader registers its hook and returns, and the ROM's own commands keep working.
 *
 * The commands are M-Flasher's (src/jl.rs: the opcodes and answers of its loader for the AC791N, from m-bootloader),
 * so the same code drives both chips. Every answer is 16 bytes, the opcode echoed in the first two:
 *
 *   FC40  identify          "PPFL", version (3 bytes), 0, load address (BE), 0, CPU MHz
 *   FC0A  flash ID          at answer[4..8]: the JEDEC ID, little-endian (0xC86013: 0xC8 0x60 0x13)
 *   FC14  buffer size       at answer[2..6]: the most FB04 takes, big-endian
 *   FC41  CRC32 addr len    at answer[2..6]: CRC32 (IEEE) of len bytes of flash at addr, big-endian
 *   FC42  unique ID         at answer[2..10]: all 0xFF, none. M-Flasher takes a unique ID as proof that a backup is
 *                           this very unit's, and then restores its factory data (calibration) too; the flash in the
 *                           pads seen (0xCD7013) answers 0x4B with what reads as a lot code ("C120706."), the same on
 *                           other pads for all we know. Without one, M-Flasher compares the factory data itself.
 *   FC46  last error        at answer[2]: the last command's error, then cleared (3: outside the flash)
 *   FC4F  restart           answered, then the boot flag is cleared and the chip reset: it starts its firmware
 *   FD05  read addr len     len bytes of flash (no answer block)
 *   FB00  erase 64 KiB      at addr; answer[2] = error
 *   FB01  erase 4 KiB       at addr; answer[2] = error
 *   FB04  write addr len 0 crc16   len bytes follow (no answer block), CRC16 (XMODEM, little-endian) of them;
 *                           written to erased flash page by page; the outcome is FC46's
 *
 * Arguments are big-endian. Starting, the loader also turns off what Pocket Pad FM-1 set up to bring the pad back by
 * itself (sketches/PocketHost, patches/base/0007): the timer that resets the chip after a while, and the ROM's
 * long-press reset on PB1, which the board holds low. The watchdog the ROM runs is fed between commands by the ROM and
 * in long operations here.
 *
 * Flash access is the base's fw/boot/flash.c (open-smc-pad-pocket, MIT): raw SPI with the SFC parked, every wait
 * bounded. tools/build_loader.sh builds it for two addresses, so a new loader never overwrites one that is running.
 */
#include <stdint.h>
#include <stddef.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;

#define VERSION             "1.0"
#define REG32(a)            (*(volatile u32 *)(a))

/* the base's fw/boot/flash.c */
int flash_begin(void);
int flash_erase_sector(u32 addr);
int flash_program(u32 addr, const u8 *data, u32 len);
int flash_read(u32 addr, u8 *buf, u32 len);
int flash_unprotect(void);
void wdt_kick(void);

/* mask ROM, through its stub table (the SDK's sdk.ld) */
#define ROM_P33_AND_1BYTE   ((void (*)(u32, u32))0x117d50u)
#define ROM_CHIP_RESET      ((void (*)(u32, u32))0x117fccu)

#define TIMER5_CON          REG32(0x1E0900u)
#define P3_PINR_CON         0x94
#define BOOT_FLAG           ((volatile u32 *)0x10884u)  /* nvram_set_boot_state()'s two words: download mode */
#define CSW_RESIDUE         ((volatile u8 *)0x1141Bu)    /* the ROM's CSW (0x11413) + 8 */

#define CMD_IDENTIFY        0xFC40
#define CMD_ONLINE          0xFC0A
#define CMD_BUFFER_SIZE     0xFC14
#define CMD_CRC32           0xFC41
#define CMD_UNIQUE_ID       0xFC42
#define CMD_LAST_ERROR      0xFC46
#define CMD_RESTART         0xFC4F
#define CMD_READ            0xFD05
#define CMD_ERASE_BLOCK     0xFB00
#define CMD_ERASE_SECTOR    0xFB01
#define CMD_WRITE           0xFB04

#define ERR_NONE            0
#define ERR_FLASH           1       /* the flash did not answer or did not finish */
#define ERR_CRC             2       /* FB04's data does not match its CRC16 */
#define ERR_RANGE           3       /* outside the flash */
#define ERR_ALIGN           4       /* an erase address not on its boundary */
#define ERR_NO_FLASH        5       /* no flash ID when the loader started */

#define BUF_SIZE            4096u
#define PAGE                256u

extern u8 image_begin[];

typedef void (*xfer_fn)(void *buf, u32 len);
static xfer_fn to_usb, from_usb;
static u8 buf[BUF_SIZE] __attribute__((aligned(4)));
static u32 flash_id, flash_size;
static u8 last_error, unprotected;

static void spi_cmd_read(u32 cmd, u32 dummies, u8 *out, u32 n);

static u32 be32(const u8 *p)
{
    return (u32)p[0] << 24 | (u32)p[1] << 16 | (u32)p[2] << 8 | p[3];
}

static void put_be32(u8 *p, u32 v)
{
    p[0] = v >> 24;
    p[1] = v >> 16;
    p[2] = v >> 8;
    p[3] = v;
}

static u16 crc16(u16 crc, const u8 *p, u32 n)
{
    while (n--) {
        crc ^= (u16)*p++ << 8;
        for (int i = 0; i < 8; i++) {
            crc = crc & 0x8000 ? (u16)(crc << 1) ^ 0x1021 : (u16)(crc << 1);
        }
    }
    return crc;
}

static u32 crc32(u32 crc, const u8 *p, u32 n)
{
    while (n--) {
        crc ^= *p++;
        for (int i = 0; i < 8; i++) {
            crc = crc & 1 ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
        }
    }
    return crc;
}

static int in_flash(u32 addr, u32 len)
{
    return flash_size && addr <= flash_size && len <= flash_size - addr;
}

/* 0xD8, as flash_erase_sector() does 0x20 */
static int erase(u32 addr, u32 size)
{
    if (size == 0x1000u) {
        return flash_erase_sector(addr);
    }
    for (u32 a = addr; a < addr + size; a += 0x1000u) {   /* the base's driver has no block erase: sectors */
        int err = flash_erase_sector(a);

        wdt_kick();
        if (err) {
            return err;
        }
    }
    return 0;
}

static void answer(u8 *resp, u16 cmd)
{
    resp[0] = cmd >> 8;
    resp[1] = cmd & 0xFF;
    to_usb(resp, 16);
}

static void clear(u8 *resp)
{
    for (int i = 0; i < 16; i++) {
        resp[i] = 0;
    }
}

static void read_flash(u32 addr, u32 len)
{
    if (!in_flash(addr, len)) {
        last_error = ERR_RANGE;
        for (u32 i = 0; i < BUF_SIZE; i++) {
            buf[i] = 0xFF;
        }
        while (len) {                       /* the host still waits for len bytes */
            u32 n = len < BUF_SIZE ? len : BUF_SIZE;

            to_usb(buf, n);
            len -= n;
        }
        return;
    }
    while (len) {
        u32 n = len < BUF_SIZE ? len : BUF_SIZE;

        if (flash_read(addr, buf, n)) {
            last_error = ERR_FLASH;
        }
        to_usb(buf, n);
        wdt_kick();
        addr += n;
        len -= n;
    }
}

static void write_flash(u32 addr, u32 len, u16 crc)
{
    if (len > BUF_SIZE) {
        len = BUF_SIZE;                     /* never more than FC14 says */
    }
    from_usb(buf, len);
    if (!in_flash(addr, len)) {
        last_error = ERR_RANGE;
        return;
    }
    if (crc16(0, buf, len) != crc) {
        last_error = ERR_CRC;
        return;
    }
    if (!unprotected) {
        if (flash_unprotect()) {
            last_error = ERR_FLASH;
            return;
        }
        unprotected = 1;
    }
    for (u32 done = 0; done < len; ) {
        u32 a = addr + done, n = PAGE - (a & (PAGE - 1));   /* never across a page */

        if (n > len - done) {
            n = len - done;
        }
        if (flash_program(a, buf + done, n)) {
            last_error = ERR_FLASH;
            return;
        }
        done += n;
    }
}

/* The identity as data, so that a host finds the version in the image
 * itself (M-Pad-Flasher looks for "PPFL"); read through a volatile pointer so
 * that it is not folded into the code as immediates. */
__attribute__((used)) static const char ident_data[8] = "PPFL" VERSION;
static const volatile char *const ident = ident_data;

static int hook(const u8 *cbw, u8 *resp)
{
    const u8 *cdb = cbw + 15;
    u16 cmd = (u16)(cdb[0] << 8 | cdb[1]);
    u32 addr = be32(cdb + 2);
    int err;

    switch (cmd) {
    case CMD_IDENTIFY:
        clear(resp);
        for (int i = 0; i < 7; i++)         /* "PPFL1.0" */
            resp[2 + i] = ident[i];
        put_be32(resp + 10, (u32)image_begin);
        resp[15] = 48;                      /* the ROM's PLL */
        answer(resp, cmd);
        break;
    case CMD_ONLINE:
        clear(resp);
        resp[4] = flash_id & 0xFF;
        resp[5] = (flash_id >> 8) & 0xFF;
        resp[6] = (flash_id >> 16) & 0xFF;
        answer(resp, cmd);
        break;
    case CMD_BUFFER_SIZE:
        clear(resp);
        put_be32(resp + 2, BUF_SIZE);
        answer(resp, cmd);
        break;
    case CMD_CRC32: {
        u32 len = be32(cdb + 6), crc = ~0u;

        clear(resp);
        if (!in_flash(addr, len)) {
            last_error = ERR_RANGE;
        } else {
            while (len) {
                u32 n = len < BUF_SIZE ? len : BUF_SIZE;

                if (flash_read(addr, buf, n)) {
                    last_error = ERR_FLASH;
                }
                crc = crc32(crc, buf, n);
                wdt_kick();
                addr += n;
                len -= n;
            }
        }
        put_be32(resp + 2, ~crc);
        answer(resp, cmd);
        break;
    }
    case CMD_UNIQUE_ID:
        clear(resp);
        for (int i = 2; i < 10; i++) {
            resp[i] = 0xFF;
        }
        answer(resp, cmd);
        break;
    case CMD_LAST_ERROR:
        clear(resp);
        resp[2] = last_error;
        last_error = ERR_NONE;
        answer(resp, cmd);
        break;
    case CMD_RESTART:
        clear(resp);
        answer(resp, cmd);
        for (volatile u32 i = 0; i < 200000u; i++) {
            /* let the answer and the ROM's status go out */
        }
        BOOT_FLAG[0] = 0;
        BOOT_FLAG[1] = 0;
        ROM_CHIP_RESET(0, 0);
        for (;;) {
        }
    case CMD_READ:
        read_flash(addr, (u32)cdb[6] << 8 | cdb[7]);
        break;
    case CMD_ERASE_BLOCK:
    case CMD_ERASE_SECTOR: {
        u32 size = cmd == CMD_ERASE_BLOCK ? 0x10000u : 0x1000u;

        clear(resp);
        if (addr & (size - 1)) {
            err = ERR_ALIGN;
        } else if (!in_flash(addr, size)) {
            err = ERR_RANGE;
        } else if (!unprotected && flash_unprotect()) {
            err = ERR_FLASH;
        } else {
            unprotected = 1;
            err = erase(addr, size) ? ERR_FLASH : ERR_NONE;
        }
        if (err) {
            last_error = (u8)err;
        }
        resp[2] = (u8)err;
        answer(resp, cmd);
        break;
    }
    case CMD_WRITE:
        write_flash(addr, (u32)cdb[6] << 8 | cdb[7], (u16)(cdb[9] | cdb[10] << 8));
        break;
    default:
        return 0;                           /* the ROM's own: FB06, FD07, FB08, and SCSI's */
    }
    /* the ROM's status leaves the residue at the length asked for: everything was sent */
    CSW_RESIDUE[0] = CSW_RESIDUE[1] = CSW_RESIDUE[2] = CSW_RESIDUE[3] = 0;
    return 1;
}

/* A command with `dummies` bytes after it, then n bytes in: RDID (0x9F, 0), unique ID (0x4B, 4). */
#define CS_PORT_SEL         REG32(0x1E511Cu)
#define SPI0_CON            REG32(0x1E1C00u)
#define SPI0_BUF            REG32(0x1E1C08u)
#define SPI0_BAUD           REG32(0x1E1C04u)
static void cs(int level)
{
    u32 base = (CS_PORT_SEL >> 5) & 1 ? 0x1E5080u : 0x1E50C0u, bit = (CS_PORT_SEL >> 5) & 1 ? 2u : 8u;

    if (level) {
        REG32(base) |= bit;
    } else {
        REG32(base) &= ~bit;
    }
    for (volatile int i = 0; i < 4; i++) {
    }
}

static int xfer(u32 out, u8 *in)
{
    SPI0_CON |= 0x8;
    if (in) {
        SPI0_CON |= 0x1000;
    } else {
        SPI0_CON &= ~0x1000u;
    }
    SPI0_BUF = out;
    for (u32 n = 0; !(SPI0_CON & 0x8000); n++) {
        if (n > 2000000u) {
            SPI0_CON &= ~0x8u;
            return -1;
        }
    }
    if (in) {
        *in = (u8)SPI0_BUF;
    }
    SPI0_CON |= 0x4000;
    SPI0_CON &= ~0x8u;
    return 0;
}

static void spi_cmd_read(u32 cmd, u32 dummies, u8 *out, u32 n)
{
    int err;

    cs(0);
    err = xfer(cmd, 0);
    for (u32 i = 0; !err && i < dummies; i++) {
        err = xfer(0xFF, 0);
    }
    for (u32 i = 0; i < n; i++) {
        out[i] = 0xFF;
        if (!err) {
            err = xfer(0xFF, &out[i]);
        }
    }
    cs(1);
}

extern u32 bss_begin[], bss_end[];

/* FB08 lands here: r0 = the ROM's argument list. Registers the hook and returns to the ROM. */
__attribute__((section(".entry"), used))
int loader_entry(u32 *args)
{
    u8 id[3];

    TIMER5_CON = 0x4000;                    /* Pocket Pad FM-1's helper: no reset after a while */
    ROM_P33_AND_1BYTE(P3_PINR_CON, 0xFE);   /* the long-press reset on PB1, which the board holds low */
    for (u32 *p = bss_begin; p < bss_end; ) {   /* M-Flasher starts a loader only after uploading it afresh */
        *p++ = 0;
    }
    flash_begin();
    SPI0_BAUD = 1;                          /* the firmware leaves 0, at a slower clock than the ROM's 48 MHz */
    spi_cmd_read(0x9F, 0, id, 3);
    flash_id = (u32)id[0] << 16 | (u32)id[1] << 8 | id[2];
    flash_size = id[2] >= 0x10 && id[2] <= 0x18 ? 1u << id[2] : 0;
    if (!flash_size) {
        last_error = ERR_NO_FLASH;
    }
    to_usb = (xfer_fn)args[0];
    from_usb = (xfer_fn)args[1];
    *(volatile u32 *)args[2] = (u32)hook;
    return 0;
}
