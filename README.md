# SMC-PAD Pocket FM

Firmware for the M-VAVE SMC-PAD Pocket with USB host mode (`PocketHost` in the file names), so that it can play an FM-1 over a USB-C cable.

The **Donner Starrypad Mini** is the same pad: the same Sinco board, factory bootloader, chip key, board config and
calibration place (its firmware says `STARRYPAD MINI_010`, the M-VAVE's `SMC-PAD Pocket_004`). On 2026-12-18 one was
backed up, given the open bootloader and flashed with `tools/pocket.py`, exactly as the M-VAVE was; afterwards it is an
"SMC-PAD Pocket MIDI" too.

**Status, 2026-12-17: works. The Pocket has played an FM-1 (running X0X) over a USB cable as its host.** Longer use is still to be tested.
[docs/PLAN.md](docs/PLAN.md) has the research, the risks and the next steps.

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
manual (`web/manual/`). A pad running SMC-PAD Pocket FM 1.0 or later is updated in place over Web MIDI. A factory pad, an
older SMC-PAD Pocket FM, or a pad waiting in update mode is sent to the flash page below, because those take a backup, a
power cycle or WebUSB. Neither page can put the factory firmware back.

## Releases

`.github/workflows/release.yml` runs `tools/ci.sh` on every push: it fetches the platform, builds everything, runs every
test and fills `web/firmware/`. A tag `v<version>` must match `FIRMWARE_VERSION` in the sketch. It also makes a release
with the firmware, the bootloader, the installer and `SHA256SUMS`, attested with build provenance, and puts `web/` on
GitHub Pages, where the install page is `https://<user>.github.io/<repo>/install/`. In the repository settings, set
Pages > Source to GitHub Actions. `backups/` is in `.gitignore`: keep it out of every commit.

## Flash page

```
python tools/flash_page.py      # serves web/ on http://localhost:8137/ ; open it in Chrome or Edge
```

Backs the Pocket up to a ZIP and flashes it, from the factory firmware or from the open bootloader. With the factory firmware it
does not flash before a backup of that session was saved and read back. It cannot put the factory firmware back.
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

From 1.0.0, SMC-PAD Pocket FM updates itself over its MIDI port: no DFU mode, no WebUSB, nothing for the player to hold.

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
