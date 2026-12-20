/* Pocket Pad FM-1's restore installer (fw/restore/restore.c): an app area at flash 0x1000, linked at 0x1E00120 like the
 * bootloader and the factory firmware there. As the base's fw/boot/install.ld: .start runs in place and moves the rest
 * to RAM 0x12000, which runs with the SFC parked and ends in a chip reset.
 */
MEMORY
{
    code (rx)  : ORIGIN = 0x1E00120, LENGTH = 0x2000 - 0x120
    ram  (rwx) : ORIGIN = 0x12000,   LENGTH = 0x1E000
}

ENTRY(restore_entry)

SECTIONS
{
    .start :
    {
        KEEP(*(.start.entry))
        ASSERT(restore_entry == ORIGIN(code), "restore_entry must be the entry point");
        KEEP(*(.start))
        . = ALIGN(4);
        start_end = .;
    } > code

    .ram :
    {
        ram_begin = .;
        *(.text .text.*)
        *(.rodata .rodata.*)
        *(.data .data.*)
        . = ALIGN(4);
        ram_end = .;
    } > ram AT > code
    ram_load = LOADADDR(.ram);

    .bss (NOLOAD) :
    {
        bss_begin = .;
        *(.bss .bss.*)
        *(COMMON)
        . = ALIGN(4);
        bss_end = .;
    } > ram

    stack_top = ORIGIN(ram) + LENGTH(ram);

    ASSERT(ram_load == start_end, ".ram is not stored right after .start")
    /* with the directory in front and cfg_tool.bin (864 bytes) behind, the area must fit RESTORE_INST_MAX (0x2000) */
    ASSERT(start_end + (ram_end - ram_begin) <= 0x1E02000 - 0x400, "restore installer too big")
}
