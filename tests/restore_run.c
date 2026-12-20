/* The restore installer (fw/restore/restore.c, built for this computer with the base's jlfs.c) on a flash file: one
 * start of the chip with the installer at 0x1000, for tests/restore_midi_test.mjs after the simulated sketch handed over.
 *   restore-run <flash file> [chip key, hex]     prints {"installer":"restart"} or {"installer":"halt"}
 * tests/build_sim.sh builds it as build/restore-run. */
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "boot.h"

static u8 flash[0x80000];
static jmp_buf done;

int flash_begin(void) { return 0; }
int flash_erase_sector(u32 a)
{
    if (a & 0xFFF || a < 0x1000 || a >= 0x75000) return -1;     /* never sector 0 or the pad's data */
    memset(flash + a, 0xFF, 0x1000);
    return 0;
}
int flash_program(u32 a, const u8 *d, u32 n)
{
    if (!n || (a & 255) + n > 256 || a < 0x1000 || a >= 0x75000) return -1;
    for (u32 i = 0; i < n; i++) flash[a + i] &= d[i];
    return 0;
}
int flash_read(u32 a, u8 *d, u32 n) { memcpy(d, flash + a, n); return 0; }
int flash_read_sr(u32 *a, u32 *b) { *a = *b = 0; return 0; }
int flash_unprotect(void) { return 0; }
void wdt_kick(void) {}
void restore_restart(void) { longjmp(done, 1); }
void restore_halt(void) { longjmp(done, 2); }
void restore_main(u32 chip_key);

int main(int argc, char **argv)
{
    if (argc < 2) { fprintf(stderr, "usage: restore-run <flash file> [key]\n"); return 2; }
    FILE *f = fopen(argv[1], "rb");
    if (!f || fread(flash, sizeof flash, 1, f) != 1) { perror(argv[1]); return 2; }
    fclose(f);
    int how = setjmp(done);
    if (!how) restore_main(argc > 2 ? (u32)strtoul(argv[2], 0, 16) : 0x980F);
    f = fopen(argv[1], "wb");
    if (!f || fwrite(flash, sizeof flash, 1, f) != 1) { perror(argv[1]); return 2; }
    fclose(f);
    printf("{\"installer\":\"%s\"}\n", how == 1 ? "restart" : "halt");
    return 0;
}
