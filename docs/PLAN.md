# USB host mode for the SMC-PAD Pocket: research and plan

Goal: plug the Pocket into an FM-1 and play it over USB, with the Pocket as USB host and the FM-1 as an ordinary
USB-MIDI device.

Status, 2026-12-17: **working on hardware.** The Pocket runs the open bootloader and Pocket Pad FM-1 (PocketHost in the file names), and played an FM-1 as its
USB host on the first attempt that got as far as looking for it.

## First connection

| | |
|---|---|
| From cable to connected | 0.42 s; the FM-1 answered the first request after one bus reset |
| The FM-1 | `1209:0001` (an open firmware's test ID), 175-byte configuration, MIDI on endpoint 1 in and out, 64 bytes |
| Session | 115 s, pads played it on channel 1; no output lost, no input errors, clean return to device mode |

The first version never looked for the FM-1: it waited for the controller to report a USB suspend, and after the computer's
cable was pulled TinyUSB still had the port configured and not suspended. The driver now watches the computer's frame
numbers instead (100 ms without a new one: it is gone).

## Findings

| Question | Answer | Basis |
|---|---|---|
| Chip | JieLi AC6966C (BR25, pi32v2), 512 KB flash. The FM-1 is a JieLi AC79 | open-smc-pad-pocket `docs/hardware.md` |
| Can it be a USB host? | The controller can: a dual-role MUSB core. JieLi's own BR25 host code uses the same start-up sequence as the FM-1's | `usb_h_sie_init`, `usb_h_ep_config` disassembled from `cpu.a` |
| Is there open firmware to build on? | Yes: [open-smc-pad-pocket](https://github.com/DRCRecoveryData/open-smc-pad-pocket) (MIT), used at `f84ab27` | builds in WSL |
| Has anyone done host mode? | Not found in the Pocket and SMC-PAD projects checked | GitHub search |
| Can it be installed without opening the case? | Yes, with the fix from [12-Step Program](https://github.com/nzimas/12-step-program), tested by its author on `SMC-PAD Pocket_004`, the version this unit runs | our installer is byte-identical to theirs; our bootloader differs only in its build time and checksums |

## Backup

`backups/SMC_PAD_Pocket_004_20261217_092714_{view,raw}.bin` and `.json`. Two passes matched and every CRC is correct. The
image includes this unit's pad calibration (`0x7E000`), so keep a copy on another machine. It is M-VAVE's firmware and
must not be published. The raw file's app area has not been compared with a ROM-mode read.

## Open risks

1. **Other FM-1 firmwares without 5 V.** The one tested, X0X, attached. The factory firmware, murmur and others are not tested.
   Fallback: the USB-C charge splitter that murmur and flutter already use.
2. **The install erases the factory firmware.** From 1.2.0, Pocket Pad FM-1 puts it back from the pad's backup over the
   normal cable (README, "Back to the factory firmware"; `sketches/PocketHost/restore_format.h`): it hands over to a restore
   installer at 0x1000, which writes the factory app area back and empties the free flash; sector 0 is never written.
   Tested on a simulated flash with a power cut at every step and against both real backups; not yet run on a pad. The
   last resort, for a pad that no longer starts at all, is still the chip's ROM download mode, using an RP2040 or ESP32-S3
   on a cut USB cable. A Cardputer ADV running
   [cardputer-synth-rescue](https://github.com/jvitkauskas/cardputer-synth-rescue) sends the same key and may do it over a
   normal cable; nobody has reported trying that on a Pocket. Its automatic repair is for other devices: do not use it here.
   The SDK's `go_mask_usb_updata()` (msd_upgrade.c, `nvram_set_boot_state(2)`) should start that ROM mode without a key,
   but the chip then appears as USB mass storage, which a browser cannot reach and a computer only as administrator.
3. **Losing power during the two sector 0 writes** (well under a second each) needs the same ROM mode to recover.
4. **The role probe is new.** A sleeping computer sees the Pocket reconnect every 2 s.

## Design

**Driver** (`fw/usb/usb_host_br25.c`, MPL-2.0): ported from the FM-1's `usb_host.c`. Differences from it:

- A 1 KB configuration buffer instead of 320 bytes: some FM-1 firmwares are larger and may have MIDI last.
- A bus reset is repeated until frames go out, and after a request fails.
- OUT and IN use separate host endpoints, as JieLi's BR25 code sets them up.
- The BR25 quirks of the base's `docs/usb-br25.md`: MaxP `0xFF`, a fresh DMA address for every packet, waiting for the RX count.
- Polled from the sketch's loop with the USB interrupt off. A pad event is sent as soon as it is queued.
- An error on the FM-1's own MIDI output does not stop the Pocket's.

**Role.** Always a device at first. While no computer uses the port, the D+ pull-up is let go for about 25 ms every 2 s. If
D+ stays high and D− low, another device is attached and the Pocket becomes host. A computer never holds D+ up, so it always
finds a device. After unplugging, the Pocket becomes a device again without a restart.

**Ways back into the bootloader:** `pocket.py flash` on a computer, two pads held at power-on, or four failed starts in a row.

## Steps

| # | Step | State |
|---|---|---|
| 1 | Back up the factory flash | done |
| 2 | Build the base; write the driver, sketch, installer tool and simulated tests | done |
| 3 | Dry run of the install against this Pocket | done, nothing written |
| 4 | Install the open bootloader | done |
| 5 | Flash Pocket Pad FM-1; all 16 pads play into the computer; reflash from the running firmware | done |
| 6 | Play the FM-1 | done |
| 7 | Repeat plugging; fast rolls; unplug while holding a note; one hour of play | |
| 8 | FM-1 firmwares: factory, murmur, flutter, tape-loops | X0X done |
| 9 | Flash page with backup (`web/`) | done against a simulated Pocket; not yet used on the real one |
