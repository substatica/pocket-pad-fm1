/* Pocket Pad FM-1's flash loader (loader/loader.c), run by the BR25 ROM's download mode from RAM.
 *
 * LOAD_ADDR (tools/build_loader.sh: 0x20000 and 0x24000, slots A and B) is where M-Flasher writes it and jumps: the
 * entry must be its first byte. 0x20000..0x28000 is clear of the ROM's RAM (0x10000..0x11520, 0x31B60 up, its vector
 * table at 0x31F00) and of what Pocket Pad FM-1 leaves running in the ROM (its helper's code near 0x18000, its record at
 * 0x31728). Code, data and .bss together stay within the slot's 16 KiB.
 */
MEMORY
{
    ram (rwx) : ORIGIN = LOAD_ADDR, LENGTH = 0x4000
}

ENTRY(loader_entry)

SECTIONS
{
    .image :
    {
        image_begin = .;
        KEEP(*(.entry))
        ASSERT(loader_entry == ORIGIN(ram), "loader_entry must be the first byte");
        *(.text .text.*)
        *(.rodata .rodata.*)
        *(.data .data.*)
        . = ALIGN(4);
        image_end = .;
    } > ram

    .bss (NOLOAD) :
    {
        bss_begin = .;
        *(.bss .bss.*)
        *(COMMON)
        . = ALIGN(4);
        bss_end = .;
    } > ram
}
