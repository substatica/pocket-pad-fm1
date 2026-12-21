# Pocket Pad FM-1

Open firmware for the M-VAVE SMC-PAD Pocket that makes it a USB host: plug it into an M-VAVE FM-1 with a USB-C cable
and its 16 pads play the FM-1, with velocity and aftertouch, no computer in between. Plugged into a computer it is an
ordinary USB MIDI pad. Four presets, palettes to match the FM-1's colours, a power-on intro and screen savers, all set
in the browser.

**[Install it from your browser](https://substatica.github.io/pocket-pad-fm1/install/)** ·
[Manual](https://substatica.github.io/pocket-pad-fm1/manual/) ·
[Preset editor](https://substatica.github.io/pocket-pad-fm1/presets.html)

**Unofficial.** Not made, supported or endorsed by M-VAVE, Donner or JieLi. Installing it is at your own risk.

## What you need

- An **M-VAVE SMC-PAD Pocket** (factory firmware `SMC-PAD Pocket_004`) or a **Donner Starrypad Mini** (`STARRYPAD MINI_010`).
  They are the same pad: the same Sinco board, factory bootloader, chip key, board config and calibration place.
  Where to get one (referral links: a purchase through them supports this project, at no extra cost to you):
  - M-VAVE SMC-PAD Pocket: [Amazon](https://referrals.substatica.com/?sku=pocket-pad),
    [AliExpress](https://referrals.substatica.com/?sku=ali-express-pocket-pad)
  - Donner Starrypad Mini: [Amazon](https://referrals.substatica.com/?sku=starrypad-mini)
- An **M-VAVE FM-1** with a firmware that is a USB MIDI device and powers the bus. Tested with X0X and
  [felucca-pad](https://github.com/substatica/felucca-pad) ([install page](https://substatica.github.io/felucca-pad/)),
  a fork of Felucca that also lights the pads from the FM-1 (its
  protocol, open to any FM-1 firmware, is in [docs/FM1.md](docs/FM1.md)).
- A computer with Chrome or Edge, and a USB cable that carries data.

## Install

Open the **[install page](https://substatica.github.io/pocket-pad-fm1/install/)** in Chrome or Edge and follow it. A pad that already runs
Pocket Pad FM-1 is updated there with one button, over MIDI. A pad with its factory firmware is sent to the [flash page](https://substatica.github.io/pocket-pad-fm1/),
which first saves a backup of the pad to your computer, then installs the open bootloader and the firmware.

**Keep the backup the flash page gives you.** It holds your pad's factory firmware, which cannot be downloaded anywhere, and
it is your way back: from 1.2.0, the install page's last card puts the factory firmware back from it, over the same USB cable
([how](#back-to-the-factory-firmware)). Without a backup there is no way back. A backup of another pad of the same model
works as well (your pad's calibration and Bluetooth data are never written); the other model's is refused, because the
M-VAVE and Donner builds keep that data in different places. The flash page asks you to confirm you have saved yours.

**If something goes wrong:** from 1.3.0, **[M-Pad-Flasher](https://github.com/substatica/m-pad-flasher/releases)**
(Windows, macOS, Linux) backs up and restores the pad's whole flash over the same USB cable, and takes the flash page's
backup ZIP as it is ([how](#download-mode-and-m-pad-flasher)). If the firmware does not start at all, hold the bottom
row's two end pads while switching the pad on and flash it again from the flash page.

**No warranty.** Pocket Pad FM-1 is provided as is (MIT licence). Its authors take no responsibility for errors, damaged or
unusable pads, lost backups or any other mishap; installing, backing up and restoring are at your own risk.

## Status

Works on hardware. Both pads above were installed (with `tools/pocket.py`) and play an FM-1 over USB; updates over MIDI
work on a real pad. The flash page's install from the factory firmware passes its tests against a simulated pad but has
not yet been run on a factory pad. Putting the factory firmware back (1.2.0) has worked on a real pad (the Donner, with
`tools/midi_update.py restore`: the firmware read back identical to its backup) and passes its tests on a simulated flash,
with a power cut at every step and with both real backups. Download mode for M-Pad-Flasher (1.3.0) has backed up and
restored both pads, an M-VAVE and a Donner. [docs/PLAN.md](docs/PLAN.md) has the research and the open risks.

## Licence and credits

MIT, except the USB host driver in `fw/usb/` (MPL-2.0). Built on
[open-smc-pad-pocket](https://github.com/DRCRecoveryData/open-smc-pad-pocket) and
[12-Step Program](https://github.com/nzimas/12-step-program); the USB host driver is ported from felucca-bsp's, as
carried in tape-loops-fm1 (Adrien Tibi, Kerem Kilic). Details in [NOTICE](NOTICE) and [LICENSE](LICENSE).

The rest of this page is for building and changing it.

## How it behaves

The Pocket starts as an ordinary USB MIDI device. While no computer is using the port, it checks every 2 s whether a USB
device is attached. If one is, the Pocket becomes its host; when it is unplugged, the Pocket is a device again.

| Idle pads | Meaning |
|---|---|
| the current preset's colour | connected to a computer or an FM-1: the pads play |
| the same, dimmer | nothing attached |
| blinking amber | a device found, being set up |
| blinking red | it does not answer; tried again every 3 s |
| blinking purple | it answered but has no MIDI input |

Hold the bottom row's two end pads while switching on to enter the bootloader.

### Presets

Four presets are stored on the Pocket: MIDI channel, a note for each pad, velocity range, aftertouch (off, per pad, channel).
As made, they are notes 36–51 on channels 1, 2, 3 and 4, with per-pad aftertouch.

- **On the Pocket:** hold pad 13, 14, 15 or 16 (the top row) while switching on, as with the factory firmware. Unplug the cable first: the
  switch does not cut USB power. The choice is remembered, and that pad is brighter than the others.
- **While playing (optional, off as made):** pick in the browser what opens the menu. *One pad of its own* (pad 16 unless you pick another)
  opens it with a tap and plays no note. *Two pads held together* (13 and 16 unless you pick others) keep their notes, and open it after half
  a second. The top row lights up; tap pad 13–16 for preset 1–4. The current preset has the colour of the other keys and blinks. Any other
  pad, or 5 s, cancels.
- **In a browser:** `presets.html`, next to the flash page. The open tab is the preset the Pocket plays. The palette (a colour for each
  preset) is set there too: there is one for each colour version of the FM-1, or pick your own.

Presets are in the storage area that flashing leaves alone.

### Intro

What the pads show at power-on, in the palette's colours: Sweep (as made: each colour in turn crosses the pads diagonally), Count-in
(a row a beat, then all on the downbeat), Level meter, Drum hit (rings spread from the middle) or Arpeggio (the notes climb the pads,
then a chord), or none. Then the pads' own lights fade in. A hit ends it at once, and plays its note; so does an FM-1 that sets the
lights. Chosen in the preset editor, which can also show it.

### Screen saver

Off as made. In the browser, choose one (Breathe, Waves, Cycle, Fire, Rain, Sparkle, Ripples, Plasma, Comet, or a mix of all) and how long
after the last hit it starts, 15 s to 30 min. A hit ends it, and plays its note. On battery it uses more power than the dim pads.

### For FM-1 firmwares

A firmware needs nothing special to be played by the Pocket. One that wants more can read the presets, set or turn off each pad's light
and switch presets: [docs/FM1.md](docs/FM1.md). Notes sent by the FM-1 also light the current preset's pads.

## Build and test (Linux or WSL)

```
tools/fetch_platform.sh     # the base firmware, SDK and compiler, about once
tools/build_base.sh         # the bootloader and installer, for the first install
tools/build.sh              # build/PocketHost.bin
tools/test.sh               # the host driver against a simulated controller and device
```

## Install page

`web/install/` is the page for everyone else, like the FM-1 firmwares' install pages: one button, English and Japanese, with a
manual (`web/manual/`). A pad running Pocket Pad FM-1 1.0 or later is updated in place over Web MIDI. A factory pad, an
older Pocket Pad FM-1, or a pad waiting in update mode is sent to the flash page below, because those take a backup, a
power cycle or WebUSB. Its last card puts the factory firmware back from the pad's backup
([Back to the factory firmware](#back-to-the-factory-firmware)).

## Releases

`.github/workflows/release.yml` runs `tools/ci.sh` on every push: it fetches the platform, builds everything, runs every
test and fills `web/firmware/`. A tag `v<version>` must match `FIRMWARE_VERSION` in the sketch. It also makes a release
with the firmware, the bootloader, the installer, the restore installer and `SHA256SUMS`, attested with build provenance, and puts `web/` on
GitHub Pages, where the install page is `https://<user>.github.io/<repo>/install/`. In the repository settings, set
Pages > Source to GitHub Actions. `backups/` is in `.gitignore`: keep it out of every commit.

## Flash page

```
python tools/flash_page.py      # serves web/ on http://localhost:8137/ ; open it in Chrome or Edge
```

Backs the Pocket up to a ZIP and flashes it, from the factory firmware or from the open bootloader. With the factory firmware it
does not flash before a backup of that session was saved and read back. The install page puts the factory firmware back.
`--prepare` only fills `web/firmware/`; `web/` then works from any https host. Every path in it is relative, so a GitHub Pages project site
(`https://<user>.github.io/<repo>/`) works. It needs Chrome or Edge on a desktop (WebUSB, Web Serial, Web MIDI with SysEx);
never publish `backups/`.

```
node --test tests/web_test.mjs    # the logic, against a simulated Pocket (and the real backup, if it is here)
node tests/web_page_test.mjs      # both pages in a headless Chrome, with a simulated Pocket
```

The preset editor is `web/presets.html`, served the same way. Its tests run the real sketch in the base's simulator:

```
bash tests/build_sim.sh             # Linux or WSL: build/sim-PocketHost
node --test tests/presets_test.mjs
```

## On the computer the Pocket is plugged into

```
python -m venv .venv
.venv\Scripts\python -m pip install -r tools\requirements.txt
.venv\Scripts\python tools\pocket.py status
.venv\Scripts\python tools\pocket.py install            # checks only
.venv\Scripts\python tools\pocket.py install --write    # REPLACES the factory firmware
.venv\Scripts\python tools\pocket.py flash build\PocketHost.bin
.venv\Scripts\python tools\pocket.py log
```

Back up first with `tools/backup_stock.py`. The installer refuses a pad that does not match its backup.

## Updating over MIDI

From 1.0.0, Pocket Pad FM-1 updates itself over its MIDI port: no DFU mode, no WebUSB, nothing for the player to hold.

```
.venv\Scripts\python tools\midi_update.py info
.venv\Scripts\python tools\midi_update.py install build\PocketHost.bin
```

The page (`web/js/update.js`) sends the same messages (`F0 7D 50 50 10..13`, in the head of `PocketHost.ino`). The pad
writes the new firmware to the top of its free flash, enciphered for where it will run, and reads every piece back. It
replies to each piece, and the page sends a piece again if a reply is lost. At the end the pad checks the CRC32 and the
app area's own checksums. Only then does it copy the firmware over itself and restart. While that copy runs (a second or
so) it must keep its power: if the copy is cut short, the bootloader finds a bad checksum and waits in DFU mode, where
`pocket.py flash` or the flash page puts a firmware back. Only a computer can start an update, never an FM-1.

An update that stops coming in is given up after 30 seconds without a message: the progress lights go, and the next
attempt starts again from the beginning.

The base's USB driver needed a fix for this (`patches/base/0005`): each endpoint had one 64-byte receive buffer, but the
controller can take in a second packet while interrupts are off, which they are for the milliseconds a flash write takes.
That packet then went into the 64 bytes after the buffer, which held the USB host driver's state, so the pad dropped an
update message now and then, or stopped taking MIDI until it was restarted. Each buffer now has room for two packets.
The console's `u` prints the driver's last USB events (tags in `fw/smcpad/usb/dcd_br25.c` of the base).

```
bash tests/update_test.sh             # update.h on a simulated flash, against jlimage's cipher
node --test tests/update_midi_test.mjs  # the page's messages against the real sketch in the simulator
node --test tests/update_web_test.mjs   # update.js against the simulated Pocket of the web tests
```

## Back to the factory firmware

From 1.2.0, Pocket Pad FM-1 puts the factory firmware back, from a backup the flash page saved before the first install:
the pad's own, or another pad's of the same model.
No extra hardware, nothing held at power-on: the install page's last card, or

```
.venv\Scripts\python tools\midi_update.py restore <the backup .zip, or backups\<name>_view.bin>
```

The install changed only flash 0x1000..0x75000: sector 0 (the chip's second-stage loader, which starts whatever is at
0x1000) and the pad's own data above 0x75000 were never written, and a factory pad has nothing between its firmware's end
(0x26000) and 0x75000. So the way back is to write 0x1000..0x26000 from the backup and empty the rest. The steps, and
where a power cut matters, are in `sketches/PocketHost/restore_format.h`:

1. The page checks the backup (its checksums, the factory firmware's own, the layout). The pad must have room: its
   firmware ends below 0x41000. The backup need not be this pad's: what is this pad's alone (Bluetooth, calibration) is
   above 0x75000 and never written, and the factory firmware is the same on every pad of a model.
2. The page sends the factory firmware and the restore installer (`fw/restore/`, 2.5 KB, built with the base's flash
   code); the pad stores them in free flash, enciphered for 0x1000, reading every piece back (`F0 7D 50 50 14..17`). On
   the first piece the pad compares the backup's directory with its own (the bootloader's, which the install copied from
   the factory's): every data area (BTIF, EXIF, USRFLASH, USRTRIM) must be where this pad has it, and the factory VM must
   stay clear of them. The other model's backup is refused there (16).
3. On go, the pad checks both again, copies the bootloader's slot aside, writes a header, then writes the installer over
   the bootloader's first sector and reads it back. If that does not read back, it puts the bootloader's sector back and
   carries on as before. Then it restarts.
4. The chip's loader runs the installer. It checks everything again (anything wrong: the bootloader goes back from the
   copy), writes the factory firmware behind itself, empties the free flash, replaces its own sector last, empties the
   staging and restarts into the factory firmware. A power cut here makes it start over.
5. The page reads sector 0 and the firmware (0..0x25000) back through the factory firmware's own read command and
   compares them with the backup. Not the factory firmware's VM, from 0x25000: it updates its settings there as it
   starts (the installer puts back the backup's).

A power cut ruins the pad (it then needs the chip's ROM download mode, docs/PLAN.md) only while the sector at 0x1000 is
being written: once in step 3 and once in step 4, tens of milliseconds each, as in the first install. The Pocket's
battery keeps it going if the cable comes out.

```
bash tests/restore_test.sh [raw.bin]      # restore.h and the installer on a simulated flash, a power cut at every step;
                                          # with a backup's raw.bin, it must come back as it, byte for byte
node --test tests/restore_midi_test.mjs   # the page's messages, the real sketch in the simulator, then the installer
node --test tests/restore_web_test.mjs    # restore.js against the simulated Pocket of the web tests
```

## Download mode and M-Pad-Flasher

From 1.3.0, Pocket Pad FM-1 answers M-Flasher's soft key (`F0 22 24 35 7D F7`, from the computer only) by restarting
into the BR25 chip's ROM USB download mode, "BR25 UBOOT1.00". There
**[M-Pad-Flasher](https://github.com/substatica/m-pad-flasher/releases)**, a fork of
[M-Flasher](https://github.com/jvitkauskas/m-flasher) with the pads added, reads and writes the whole 512 KiB flash
with its own loader in the chip's RAM ([loader/](loader/), built by `tools/build_loader.sh`): a backup, or a restore
of one, the flash page's ZIP included, every write checked by the chip's CRC32. A backup of another pad leaves this
pad's own data (0x75000 up) as it is. With nothing connecting, the pad starts its firmware again after about two
minutes; the flash is not touched until M-Pad-Flasher writes.

Entering the ROM from a running firmware means undoing what a reset would (interrupts, hardware breakpoints, MMU,
clocks): `patches/base/0007-rom-download-mode.patch`. The loader turns off the ROM's long-press reset on PB1, which
the board holds low.

## Reading the host log

The log survives unplugging as long as the Pocket stays switched on: try the FM-1, move the cable to the computer, run
`pocket.py log`. Each line is `ms op result a b` (a and b in hex). A negative result is an error: −1 no answer, −2 refused,
−3 timed out.

| op | step | a | b |
|---|---|---|---|
| `F` | the computer: a 1 here, 0 gone | 0/1 | TinyUSB: 1 connected, 2 suspended, 4 configured |
| `p` | a look at the line that found no device (when it changes) | D+/D− (2 = D+ high) | |
| `P` | a device's D+ seen, becoming host | | |
| `H` | controller up as host | DEVCTL (bit 6: full-speed device seen) | D+/D− |
| `r` | after a bus reset | DEVCTL | frames sent in 3 ms: 0 means the bus is dead |
| `d` `a` `D` | first descriptor, address, full descriptor | | `D`: VID and PID |
| `c` `C` | configuration size, then all of it | bytes | |
| `m` | its MIDI interface | interface, alternate | OUT endpoint, size, IN endpoint, size |
| `s` `i` | configured, alternate setting chosen | | |
| `=` | result | 2 connected, 3 failed, 4 no MIDI | |
| `L` `R` | output lost, input given up | CSR | `L`: events dropped |
| `U` | back to being a device | the state it left | |
