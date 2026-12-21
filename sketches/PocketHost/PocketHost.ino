// Pocket Pad FM-1
//
// The Pocket as a USB MIDI controller that can also be the USB host: plugged into an FM-1 (USB-C to USB-C) it
// plays it; plugged into a computer it is a USB MIDI device and a serial console, as any sketch is.
//
//   pads        play the current one of four presets: channel, a note for each pad, velocity range, aftertouch.
//               As made: notes 36..51 on MIDI channel 1, 2, 3 and 4
//   presets     hold one of the top row's pads (13..16 = preset 1..4) while switching on; it is remembered.
//               They are edited in a browser (web/presets.html), which can also turn on the menu: the top row lights up
//               to choose a preset while playing. One pad opens it with a tap and plays nothing, or two pads that
//               play as always open it when they are held together
//   idle pads   the current preset's colour: connected, to a computer or an FM-1    dimmer: nothing attached
//               blinking amber: an FM-1 being found    blinking red: it did not answer (tried again)
//               blinking purple: it has no MIDI input
//               the current preset's pad in the top row is brighter
//   lights      the other end can light pads with notes and take over their colours with SysEx (docs/FM1.md)
//   intro       at power-on, in the palette's colours (intros.h; Sweep as made, or none); then the pads fade in. A hit
//               ends it
//   screen saver  if one is set: after some time without a hit, until the next one, which plays as always
//   at power-on hold the bottom-left and bottom-right pads for a second: the bootloader (DFU)
//   updates     over MIDI from a computer (update.h; the install page): the pads fill up as it comes in
//
// Serial console (a computer, any speed):  l  the USB host's log, kept since power-on    b  the bootloader    v  version
//   u  the USB device driver's last events
#include <SMCPad.h>
#include <usb_host_br25.h>
#include "savers.h"
#include "intros.h"
#include "update.h"
#include "restore.h"

const char FIRMWARE_VERSION[] = "1.3.0";        // Pocket Pad FM-1's; a release is tagged v<this>

enum { AT_OFF, AT_PAD, AT_CHANNEL };            // pressure: not sent, polyphonic aftertouch, channel aftertouch

struct Preset {                                 // as stored and as sent to the editor: all bytes below 128
  uint8_t channel;                              // 0..15
  uint8_t aftertouch;                           // AT_*
  uint8_t velMin, velMax;                       // 1..127: what the softest and the hardest hit send
  uint8_t note[16];
};
const int PRESETS = 4, PRESET_PAD = 12;         // the top row's first pad chooses preset 1
const uint32_t MENU_MS = 5000;                  // the menu closes by itself
const uint32_t HOLD_MS = 500;                   // two pads held this long open it: hits at the same time do not
// smcpad_store_*: a key for each preset, then the current one's number, the menu's pads, the palette, the screen saver,
// the intro (tests/sim_host.ino knows KEY_INTRO)
const int KEY_PRESET = 0, KEY_CURRENT = PRESETS, KEY_MENU = PRESETS + 1, KEY_PALETTE = PRESETS + 2, KEY_SAVER = PRESETS + 3,
          KEY_INTRO = PRESETS + 4;
const uint32_t SAVER_UNIT = 15000;             // its delay is stored in these
const uint32_t PREVIEW_MS = 10000;

const int DFU_PAD_A = 0, DFU_PAD_B = 3;     // the bottom row's ends
const int TOUCHED = 150;                    // smcpad_pad_raw() of a pressed pad
const int PRESS_FROM = 250, PRESS_FULL = 980;

static Preset presets[PRESETS];
static uint8_t current, storedCurrent;
static uint8_t menuPads[2], storedMenu[2];  // 1..16: one opens the menu and plays nothing; two play, and open it held together; 0, 0: no menu
static uint16_t held;               // pads that are down
static bool bothHeld;               // the menu's two pads are, since heldAt, and have not opened it yet
static uint32_t heldAt;
static uint8_t palette[PRESETS][3] = { { 127, 0, 0 }, { 127, 90, 0 }, { 0, 127, 0 }, { 0, 40, 127 } };   // R, G, B: 0..127
static bool menuOpen;
static uint8_t saver[2] = { savers::OFF, 8 };   // which, and after how many SAVER_UNITs (1..127)
static uint32_t activeAt, previewAt;
static int lastState = -1;
static uint8_t preview;             // the editor shows this one for a moment
static uint8_t intro = intros::SWEEP;   // what the pads show at power-on (intros.h)
static uint8_t introShown;          // the intro that is playing, 0: none
static void startIntro(int kind);   // (lights, below)

// what the other end does with the lights; forgotten when it is unplugged
static bool talks;                  // it knows this SysEx: it is told when a preset is chosen on the pads
static uint16_t taken;              // pads whose colour it has set
static uint8_t takenColor[16][3];   // R, G, B: 0..127
static uint16_t noteOn;             // pads it holds lit with a note
static uint8_t noteLight[16];       // how bright, 0: not lit
static uint32_t noteAt[16];
static uint32_t menuSince;

static uint16_t sounding;           // pads whose note the other end has on
static uint16_t pendingOff;         // note-offs still to be sent: one must never be lost
static uint8_t soundingNote[16], soundingChannel[16];   // (the preset may change meanwhile)
static uint8_t lastPressure[16];
static uint32_t pressureAt[16];
static uint8_t channelPressure, channelPressureOn;      // the last channel aftertouch, and its channel

// who is at the other end
enum { NOBODY, COMPUTER, FINDING, PLAYING, NO_ANSWER, NO_MIDI };

static int link() {
  switch (smcpad_usbhost_state()) {
    case SMCPAD_USBHOST_SEARCHING: return FINDING;
    case SMCPAD_USBHOST_CONNECTED: return PLAYING;
    case SMCPAD_USBHOST_FAILED:    return NO_ANSWER;
    case SMCPAD_USBHOST_NO_MIDI:   return NO_MIDI;
  }
  return smcpad_usb_power() ? COMPUTER : NOBODY;
}

// ---------------------------------------------------------------- updates (update.h)
#ifndef POCKET_SIM                              // (tests/sim_host.ino has its own)
extern "C" {
extern uint32_t boot_info[];                    // what the uboot handed over: [7] is the chip id, its SFC key | trim << 16
extern uint32_t UPDATA_BEG;                     // kept across a reset: the update copy leaves its result here
int smcpad_flash_erase_sector(uint32_t addr, int attempts);                     // the base's core: smcpad_flash.c
int smcpad_flash_program(uint32_t addr, const uint8_t *data, uint32_t len, int attempts);
int smcpad_flash_copy_and_reset(uint32_t dst, uint32_t src, uint32_t len, uint32_t erase_len);
void smcpad_enter_rom_download(void);                   // the base's core (patch 0007): does not return
void smcpad_usb_detach(void);                           // the base's core (patch 0007): off the bus
void smcpad_reset(void);                                                        // off USB, then a chip reset
}
static int flashErase(uint32_t a) { return smcpad_flash_erase_sector(a, 3) > 0 ? 0 : -1; }
static int flashProgram(uint32_t a, const uint8_t *d, uint32_t n) { return smcpad_flash_program(a, d, n, 3) > 0 ? 0 : -1; }
static void flashRead(uint32_t a, uint8_t *d, uint32_t n) { memcpy(d, (const void *)(0x1E00000u + a - 0x1000u), n); }  // as mapped
static uint16_t chipKey() { return boot_info[7] & 0xFFFF; }
static uint32_t takeCopyResult() { uint32_t v = UPDATA_BEG; if ((v & 0xFFFF0000u) == 0x5CD00000u) UPDATA_BEG = 0; return v; }
static void copyAndReset(uint32_t dst, uint32_t src, uint32_t len, uint32_t erase) { smcpad_flash_copy_and_reset(dst, src, len, erase); }
static void restartForRestore() { smcpad_reset(); }
// off the bus, as the base's `J` (the computer finds the ROM as a new device), then into the ROM's download mode
static void enterRomDownload() { smcpad_usb_detach(); delay(500); smcpad_enter_rom_download(); }
#endif
static fwupdate::Flash flashOps = { flashErase, flashProgram, flashRead, 0 };
static fwupdate::Updater updater(flashOps);
static fwrestore::Restorer restorer(flashOps);  // putting the factory firmware back (restore.h)
static uint8_t lastUpdate;          // how the copy before this start went: 0 there was none, 1 checked, 2 it had problems
const uint32_t UPDATE_QUIET_MS = 30000;   // an update that has had no message for this long is given up
static uint32_t updateAt;           // its last message

static bool midi(uint8_t status, uint8_t channel, uint8_t d1, uint8_t d2) {
  uint8_t p[4] = { (uint8_t)(status >> 4), (uint8_t)(status | channel), d1, d2 };
  return smcpad_usbmidi_write(p);
}

static bool choosePreset(int n, bool store = true);
static void sendChosen();

static bool oneMenuPad(int pad) { return !menuPads[1] && pad + 1 == menuPads[0]; }

static void openMenu() {
  menuOpen = true;
  menuSince = millis();
  bothHeld = false;
}

static void onPress(int pad, int velocity) {
  preview = 0;
  held |= 1u << pad;
  if (menuOpen) {                                     // this press answers the menu: it plays nothing
    menuOpen = false;
    if (pad >= PRESET_PAD) {
      choosePreset(pad - PRESET_PAD);
      sendChosen();
    }
    return;
  }
  if (oneMenuPad(pad)) {
    openMenu();
    return;
  }
  if (menuPads[1] && (pad + 1 == menuPads[0] || pad + 1 == menuPads[1])) {
    uint16_t both = 1u << (menuPads[0] - 1) | 1u << (menuPads[1] - 1);
    bothHeld = (held & both) == both;
    heldAt = millis();
  }
  if (pendingOff & (1u << pad)) return;               // (its last note is still on: the queue is full)
  const Preset &p = presets[current];
  if (midi(0x90, p.channel, p.note[pad], p.velMin + (velocity - 1) * (p.velMax - p.velMin) / 126)) {
    sounding |= 1u << pad;
    soundingNote[pad] = p.note[pad];
    soundingChannel[pad] = p.channel;
  }
  lastPressure[pad] = 0;
}

static void onRelease(int pad) {
  held &= ~(1u << pad);
  if (pad + 1 == menuPads[0] || pad + 1 == menuPads[1]) bothHeld = false;
  if (sounding & (1u << pad)) pendingOff |= 1u << pad;
}

static void sendNoteOffs() {
  for (int pad = 0; pad < 16; pad++) {
    if ((pendingOff & (1u << pad)) && midi(0x80, soundingChannel[pad], soundingNote[pad], 0)) {
      pendingOff &= ~(1u << pad);
      sounding &= ~(1u << pad);
    }
  }
}

static int pressure(int pad) {
  return constrain((SMCPad.padPressure(pad) - PRESS_FROM) * 127L / (PRESS_FULL - PRESS_FROM), 0L, 127L);
}

static void sendPadPressure() {
  uint32_t now = millis();
  for (int pad = 0; pad < 16; pad++) {
    if (!(sounding & (1u << pad)) || (pendingOff & (1u << pad)) || now - pressureAt[pad] < 20) continue;
    int v = pressure(pad);
    if (abs(v - lastPressure[pad]) < 3) continue;
    if (midi(0xA0, soundingChannel[pad], soundingNote[pad], v)) lastPressure[pad] = v;
    pressureAt[pad] = now;
  }
}

// the hardest pressed pad's; always back to 0, also when another preset was chosen meanwhile
static void sendChannelPressure() {
  static uint32_t at;
  const Preset &p = presets[current];
  int v = 0;
  if (!channelPressure) channelPressureOn = p.channel;
  if (p.aftertouch == AT_CHANNEL && channelPressureOn == p.channel) {
    for (int pad = 0; pad < 16; pad++) if ((sounding & ~pendingOff) & (1u << pad)) v = max(v, pressure(pad));
  }
  if (v == channelPressure || (v && abs(v - channelPressure) < 3) || millis() - at < 20) return;
  if (midi(0xD0, channelPressureOn, v, 0)) channelPressure = v;
  at = millis();
}

// ---------------------------------------------------------------- presets

static bool valid(const Preset &p) {
  for (int pad = 0; pad < 16; pad++) if (p.note[pad] > 127) return false;
  return p.channel < 16 && p.aftertouch <= AT_CHANNEL && p.velMin >= 1 && p.velMin <= p.velMax && p.velMax <= 127;
}

// none, one, or two that differ
static bool validMenu(const uint8_t *m) { return m[0] <= 16 && m[1] <= 16 && (!m[1] || (m[0] && m[0] != m[1])); }

static void setMenu(const uint8_t *m) {
  memcpy(menuPads, m, 2);
  menuOpen = false;
  bothHeld = false;
}

static bool validSaver(const uint8_t *s) { return s[0] < savers::KINDS && s[1] >= 1 && s[1] <= 127; }

struct Stored { uint8_t magic, version; Preset preset; };

static void loadPresets() {
  for (int n = 0; n < PRESETS; n++) {
    Stored s;
    if (smcpad_store_read(KEY_PRESET + n, &s, sizeof s) == sizeof s && s.magic == 'P' && s.version == 1 && valid(s.preset)) {
      presets[n] = s.preset;
      continue;
    }
    presets[n] = { (uint8_t)n, AT_PAD, 1, 127, {} };
    for (int pad = 0; pad < 16; pad++) presets[n].note[pad] = 36 + pad;
  }
  if (smcpad_store_read(KEY_CURRENT, &current, 1) != 1 || current >= PRESETS) current = 0;
  storedCurrent = current;
  uint8_t m[2];
  if (smcpad_store_read(KEY_MENU, m, 2) != 2) {
    m[1] = 0;                                         // (stored by an older version: one byte)
    if (smcpad_store_read(KEY_MENU, m, 1) != 1) m[0] = 0;
  }
  if (!validMenu(m)) m[0] = m[1] = 0;
  memcpy(storedMenu, m, 2);
  setMenu(m);
  uint8_t colors[sizeof palette];
  if (smcpad_store_read(KEY_PALETTE, colors, sizeof colors) == sizeof colors) {
    for (uint8_t &c : colors) c &= 127;
    memcpy(palette, colors, sizeof palette);
  }
  uint8_t s[2];
  if (smcpad_store_read(KEY_SAVER, s, 2) == 2 && validSaver(s)) memcpy(saver, s, 2);
  uint8_t i;
  if (smcpad_store_read(KEY_INTRO, &i, 1) == 1 && i < intros::KINDS) intro = i;
}

static bool savePreset(int n, const Preset &p) {
  Stored s = { 'P', 1, p }, back;
  return smcpad_store_write(KEY_PRESET + n, &s, sizeof s) > 0 &&
         smcpad_store_read(KEY_PRESET + n, &back, sizeof back) == sizeof back && !memcmp(&s, &back, sizeof s);
}

static bool choosePreset(int n, bool store) {
  if (n != current) pendingOff |= sounding;
  if (n != current) memset(noteLight, 0, sizeof noteLight);     // (they were the old preset's notes)
  sendNoteOffs();                                     // before the flash write, which takes a moment
  current = n;
  if (!store || n == storedCurrent) return true;
  if (smcpad_store_write(KEY_CURRENT, &current, 1) <= 0) return false;
  storedCurrent = n;
  return true;
}

// The SysEx: F0 7D 50 50 <command> ... F7 (7D: the manufacturer ID for private use). Presets are 0..3 and as in
// struct Preset. The answers:
//   01            ->  41 <version 7> <current preset> <menu pad> <screen saver> <its delay> <palette> <4 presets> <2nd menu pad>
//                     <intro>
//   02 n <preset> ->  42 n ok        stored; plays at once if it is the current one
//   03 n          ->  43 n ok        the current preset from now on; also sent when one is chosen on the pads
//   04 pad [pad2] ->  44 pad ok      the menu's pad, 1..16, or its two pads; 0 for no menu
//   05 <palette>  ->  45 ok          R, G, B for each preset
//   08 saver t    ->  48 saver ok    the screen saver (savers.h, 0 for none) and its delay, in 15 s
//   09 saver      ->  49 saver ok    shows it now, for 10 s or until a pad is hit
//   0A intro      ->  4A intro ok    what the pads show at power-on (intros.h, 0 for none)
//   0B intro      ->  4B intro ok    shows it now
//   06 <pad R G B> ...               takes over pads' colours: pad 1..16, 0 for all; 0 0 0 is dark. No answer
//   07                               gives them all back. No answer
// A later version only adds to the end of the answer to 01.
// The firmware update (update.h), from a computer only; numbers in 7-bit groups, lowest first (sizes 3, CRC32 5):
//   10                    ->  50 <protocol 1> <last update: 0 none, 1 done, 2 problems> <largest size> <version, ASCII>
//   11 size crc32         ->  51 result      staging erased for it (takes a second or two)
//   12 offset <data>      ->  52 offset result    a piece of at most 512 bytes, 7 in 8 (update.h pack), in order
//   13                    ->  53 result      all checked: then it copies itself and restarts, back in a few seconds
// result: 1 done; else update.h's Result. A firmware without these does not answer 10.
// Putting the factory firmware back (restore.h, restore_format.h), from 1.2.0; a part is 1 the factory image, 2 the
// installer, each sent plain like an update:
//   14                    ->  54 <room: 1, or 10 too big> <chip key, 3 groups> <CRC32 of each sector 0x75000..0x7F000>
//   15 part size crc32    ->  55 part result         its staging erased for it
//   16 part offset <data> ->  56 part offset result  a piece, as for 12
//   17                    ->  57 result      all checked, the bootloader's slot copied aside and the installer handed
//                                            over to: then it restarts, and the installer puts the factory firmware
//                                            back (about 15 s). result: 1 done; else restore.h's Result
// When the Pocket is the host, the device (an FM-1) has only 01, 03, 04, 06 and 07, and its 03 and 04 are not stored: a
// firmware may switch often, which would wear the flash. The preset the player chose comes back at the next power-on, the
// player's menu pads when the FM-1 is unplugged.
static void sendSysEx(const uint8_t *body, int len) {
  uint8_t m[4 + 8 + sizeof palette + sizeof presets + 1];              // the longest: the answer to 01
  if (len > (int)sizeof m - 5) return;
  int n = 0;
  m[n++] = 0xF0; m[n++] = 0x7D; m[n++] = 'P'; m[n++] = 'P';
  memcpy(m + n, body, len);
  n += len;
  m[n++] = 0xF7;
  for (int i = 0, tries = 0; i < n && tries < 200; ) {
    int take = min(n - i, 3);
    uint8_t p[4] = { (uint8_t)(i + take == n ? 4 + take : 4), 0, 0, 0 };
    memcpy(p + 1, m + i, take);
    if (smcpad_usbmidi_write(p)) i += take;
    else { tries++; delay(1); }                       // the queue is full
  }
}

static void takeColors(const uint8_t *c, int n) {
  for (; n >= 4; c += 4, n -= 4) {
    for (int pad = 0; pad < 16; pad++) {
      if (c[0] && pad != c[0] - 1) continue;
      memcpy(takenColor[pad], c + 1, 3);
      taken |= 1u << pad;
    }
  }
}

// M-Flasher's "soft key" (F0 22 24 35 7D F7, as M-VAVE's firmwares and Felucca take it): restart into the chip's ROM
// USB download mode, where M-Pad-Flasher (M-Flasher with the Pocket) backs up and restores the whole flash over the
// same cable, with its loader (loader/). Only from the computer, never from an FM-1. The flash is not touched: with nothing
// connecting, the pad starts this firmware again after about two minutes (patch 0007), as it does when switched off and on.
static const uint8_t SOFT_KEY[] = { 0xF0, 0x22, 0x24, 0x35, 0x7D, 0xF7 };

static void onSysEx(const uint8_t *m, int len, bool editor) {
  if (editor && len == (int)sizeof SOFT_KEY && !memcmp(m, SOFT_KEY, sizeof SOFT_KEY)) {
    sendNoteOffs();
    delay(20);                                        // (let the note-offs leave)
    enterRomDownload();
  }
  if (len < 6 || m[1] != 0x7D || m[2] != 'P' || m[3] != 'P') return;
  const uint8_t *arg = m + 5;
  int args = len - 6;
  talks = true;
  activeAt = millis();
  if (m[4] >= 0x11 && m[4] <= 0x17) updateAt = activeAt;     // (the update or the restore is still coming)
  if (m[4] == 6 && args % 4 == 0) takeColors(arg, args);
  else if (m[4] == 7 && args == 0) taken = 0;
  else if (m[4] == 1 && args == 0) {
    uint8_t r[8 + sizeof palette + sizeof presets] = { 0x41, 7, current, menuPads[0], saver[0], saver[1] };
    memcpy(r + 6, palette, sizeof palette);
    memcpy(r + 6 + sizeof palette, presets, sizeof presets);
    r[sizeof r - 2] = menuPads[1];
    r[sizeof r - 1] = intro;
    sendSysEx(r, sizeof r);
  } else if (m[4] == 3 && args == 1) {
    const uint8_t r[] = { 0x43, arg[0], arg[0] < PRESETS && choosePreset(arg[0], editor) };
    if (r[2]) menuOpen = false;
    sendSysEx(r, sizeof r);
  } else if (m[4] == 4 && (args == 1 || args == 2)) {
    const uint8_t pads[2] = { arg[0], (uint8_t)(args == 2 ? arg[1] : 0) };
    bool ok = validMenu(pads) && (!editor || smcpad_store_write(KEY_MENU, pads, 2) > 0);
    if (ok) {
      if (editor) memcpy(storedMenu, pads, 2);
      setMenu(pads);
    }
    const uint8_t r[] = { 0x44, arg[0], ok };
    sendSysEx(r, sizeof r);
  } else if (!editor) {
    return;
  } else if (m[4] == 2 && args == 1 + (int)sizeof(Preset)) {
    Preset p;
    memcpy(&p, arg + 1, sizeof p);
    bool ok = arg[0] < PRESETS && valid(p) && savePreset(arg[0], p);
    if (ok) {
      if (arg[0] == current) pendingOff |= sounding;
      presets[arg[0]] = p;
    }
    const uint8_t r[] = { 0x42, arg[0], ok };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 5 && args == (int)sizeof palette) {
    bool ok = smcpad_store_write(KEY_PALETTE, arg, sizeof palette) > 0;
    if (ok) memcpy(palette, arg, sizeof palette);
    const uint8_t r[] = { 0x45, ok };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 8 && args == 2) {
    bool ok = validSaver(arg) && smcpad_store_write(KEY_SAVER, arg, 2) > 0;
    if (ok) memcpy(saver, arg, 2);
    const uint8_t r[] = { 0x48, arg[0], ok };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 0x0A && args == 1) {
    bool ok = arg[0] < intros::KINDS && smcpad_store_write(KEY_INTRO, arg, 1) > 0;
    if (ok) intro = arg[0];
    const uint8_t r[] = { 0x4A, arg[0], ok };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 0x0B && args == 1) {
    bool ok = arg[0] < intros::KINDS;
    if (ok) startIntro(arg[0]);
    const uint8_t r[] = { 0x4B, arg[0], ok };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 0x10 && args == 0) {
    uint8_t r[6 + sizeof FIRMWARE_VERSION] = { 0x50, fwupdate::PROTOCOL, lastUpdate };
    fwupdate::put7(r + 3, updater.largest(), 3);
    memcpy(r + 6, FIRMWARE_VERSION, sizeof FIRMWARE_VERSION - 1);
    sendSysEx(r, sizeof r - 1);
  } else if (m[4] == 0x11 && args == 8) {
    sendNoteOffs();                                   // (a held note must not hang while the flash is busy)
    restorer.abandon();                               // (they share the free flash)
    const uint8_t r[] = { 0x51, updater.begin(fwupdate::get7(arg, 3), fwupdate::get7(arg + 3, 5)) };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 0x12 && args > 3 && args <= 3 + (int)fwupdate::packedSize(fwupdate::CHUNK)) {
    static uint8_t data[fwupdate::CHUNK];
    uint32_t n = fwupdate::unpack(arg + 3, args - 3, data);
    const uint8_t r[] = { 0x52, arg[0], arg[1], arg[2], updater.piece(fwupdate::get7(arg, 3), data, n) };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 0x13 && args == 0) {
    const uint8_t r[] = { 0x53, updater.finish() };
    sendSysEx(r, sizeof r);
    if (r[1] == fwupdate::OK && updater.readyToApply()) {
      smcpad_usbmidi_flush();
      for (int pad = 0; pad < 16; pad++) SMCPad.padColor(pad, 0x202020);
      SMCPad.show();
      delay(300);                                     // (the answer on its way)
      copyAndReset(fwupdate::APP, updater.source(), updater.length(), updater.eraseLength());
      const uint8_t no[] = { 0x53, fwupdate::REFUSED };    // only if the core refused its arguments
      sendSysEx(no, sizeof no);
    }
  } else if (m[4] == 0x14 && args == 0) {
    uint32_t crcs[fwrestore::DATA_SECTORS];
    restorer.dataCrcs(crcs);
    uint8_t r[5 + 5 * fwrestore::DATA_SECTORS] = { 0x54, (uint8_t)(restorer.room() ? fwrestore::OK : fwrestore::NO_ROOM) };
    fwupdate::put7(r + 2, flashOps.key, 3);
    for (uint32_t i = 0; i < fwrestore::DATA_SECTORS; i++) fwupdate::put7(r + 5 + 5 * i, crcs[i], 5);
    sendSysEx(r, sizeof r);
  } else if (m[4] == 0x15 && args == 9) {
    sendNoteOffs();
    updater.abandon();
    const uint8_t r[] = { 0x55, arg[0], restorer.begin(arg[0], fwupdate::get7(arg + 1, 3), fwupdate::get7(arg + 4, 5)) };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 0x16 && args > 4 && args <= 4 + (int)fwupdate::packedSize(fwupdate::CHUNK)) {
    static uint8_t data[fwupdate::CHUNK];
    uint32_t n = fwupdate::unpack(arg + 4, args - 4, data);
    const uint8_t r[] = { 0x56, arg[0], arg[1], arg[2], arg[3], restorer.piece(arg[0], fwupdate::get7(arg + 1, 3), data, n) };
    sendSysEx(r, sizeof r);
  } else if (m[4] == 0x17 && args == 0) {
    sendNoteOffs();
    const uint8_t r[] = { 0x57, restorer.go() };
    sendSysEx(r, sizeof r);
    if (restorer.readyToRestart()) {
      smcpad_usbmidi_flush();
      for (int pad = 0; pad < 16; pad++) SMCPad.padColor(pad, 0x201000);
      SMCPad.show();
      delay(300);                                     // (the answer on its way)
      restartForRestore();                            // the installer is at 0x1000 now
    }
  } else if (m[4] == 9 && args == 1) {
    bool ok = arg[0] < savers::KINDS;
    if (ok) {
      preview = arg[0];
      previewAt = millis();
    }
    const uint8_t r[] = { 0x49, arg[0], ok };
    sendSysEx(r, sizeof r);
  }
}

static void sendChosen() {
  const uint8_t r[] = { 0x43, current, 1 };
  if (talks || link() == COMPUTER) sendSysEx(r, sizeof r);
}

// a note that a pad of the current preset plays lights that pad, whoever sends it
static void onNote(uint8_t status, uint8_t note, uint8_t velocity) {
  const Preset &p = presets[current];
  if ((status & 15) != p.channel) return;
  bool on = (status & 0x10) && velocity;
  for (int pad = 0; pad < 16; pad++) {
    if (p.note[pad] != note) continue;
    if (on) {
      noteOn |= 1u << pad;
      noteLight[pad] = 16 + velocity * 48 / 127;
      noteAt[pad] = activeAt = millis();
    } else noteOn &= ~(1u << pad);
  }
}


// SysEx comes in USB-MIDI packets of code 4 (it goes on) and 5, 6, 7 (it ends, with 1, 2, 3 bytes)
static void readMidi(bool editor) {
  static uint8_t buf[6 + 4 + 586];                    // the longest: 16 with a whole piece (update.h packedSize(512) = 586)
  static int len = -1;                                // -1: not in a message, or in one that is too long
  uint8_t p[4];
  while (smcpad_usbmidi_read(p)) {
    int code = p[0] & 15;
    if (code == 8 || code == 9) onNote(p[1], p[2], p[3]);
    if (code < 4 || code > 7) continue;
    int n = code == 4 ? 3 : code - 4;
    if (p[1] == 0xF0) len = 0;
    for (int i = 0; i < n && len >= 0; i++) {
      if (len == sizeof buf) len = -1;
      else buf[len++] = p[1 + i];
    }
    if (code == 4) continue;
    if (len > 0 && buf[len - 1] == 0xF7) onSysEx(buf, len, editor);
    len = -1;
  }
}

// ---------------------------------------------------------------- lights, console

// A colour (R, G, B: 0..127) at a brightness (its strongest part at most `level`). Squared: LEDs are linear, screens are not.
static uint32_t color(const uint8_t *from, uint32_t level) { return intros::light(from, level); }

static uint32_t presetColor(int n, uint32_t level) { return color(palette[n], level); }

// No more light in all than sixteen pads hit at once give: the other end could ask for more than the battery is for.
static void limit(uint32_t *c) {
  const uint32_t MOST = 16 * 3 * 0x40;
  uint32_t sum = 0;
  for (int pad = 0; pad < 16; pad++) sum += (c[pad] >> 16) + (c[pad] >> 8 & 255) + (c[pad] & 255);
  if (sum <= MOST) return;
  for (int pad = 0; pad < 16; pad++) {
    c[pad] = (c[pad] >> 16) * MOST / sum << 16 | (c[pad] >> 8 & 255) * MOST / sum << 8 | (c[pad] & 255) * MOST / sum;
  }
}

// Draws the screen saver when it is time for it. Not over the other end's lights, the menu or trouble.
static bool showSaver(int state) {
  uint32_t now = millis();
  if (preview && now - previewAt >= PREVIEW_MS) {
    preview = 0;
    activeAt = now;
  }
  for (int pad = 0; pad < 16; pad++) if (SMCPad.padPressure(pad) > TOUCHED) activeAt = now;
  if (menuOpen || state != lastState || taken) activeAt = now;
  lastState = state;
  if (menuOpen || taken || state == FINDING || state == NO_ANSWER || state == NO_MIDI) return false;
  uint32_t delay = saver[1] * SAVER_UNIT;
  if (!preview && (!saver[0] || now - activeAt < delay)) return false;
  uint32_t c[16];
  if (savers::run(preview ? preview : saver[0], preview ? now - previewAt : now - activeAt - delay, c)) {
    limit(c);
    for (int pad = 0; pad < 16; pad++) SMCPad.padColor(pad, c[pad]);
    SMCPad.show();
  }
  return true;
}

// The intro (intros.h) at power-on, and the editor's preview of one. Over everything but an update, the other end's
// colours and the menu, which all end it, as a hit does. When it is over, the pads' own lights fade in.
const uint32_t FADE_MS = 600;
static uint32_t introAt, fadeAt;
static bool fading;

static bool anyTouched() {
  for (int pad = 0; pad < 16; pad++) if (SMCPad.padPressure(pad) > TOUCHED) return true;
  return false;
}

static void startIntro(int kind) {
  introShown = kind;
  introAt = millis();
  fading = false;
}

static bool showIntro() {
  static uint32_t frame;
  if (!introShown) return false;
  uint32_t now = millis(), t = now - introAt;
  if (anyTouched() || taken || menuOpen || updater.total()) {
    introShown = 0;
    return false;
  }
  if (t >= intros::LENGTH[introShown]) {
    introShown = 0;
    fading = true;
    fadeAt = now;
    return false;
  }
  if (t > 0 && t / 15 == frame) return true;          // (a new picture every 15 ms is smooth enough)
  frame = t / 15;
  uint32_t c[16];
  intros::draw(introShown, t, palette, c);
  limit(c);
  for (int pad = 0; pad < 16; pad++) SMCPad.padColor(pad, c[pad]);
  SMCPad.show();
  return true;
}

// The pads' own lights, `c`, fading in after an intro: dimmed, or false when the fade is over (or a hit ended it)
static bool fadeIn(uint32_t *c) {
  static uint32_t frame;
  if (!fading) return false;
  uint32_t t = millis() - fadeAt;
  if (t >= FADE_MS || anyTouched()) {
    fading = false;
    return false;
  }
  uint32_t k = t * 256 / FADE_MS;
  k = k * k / 256;                                    // (squared: as even to the eye as the colours are)
  for (int pad = 0; pad < 16; pad++) {
    c[pad] = (c[pad] >> 16) * k / 256 << 16 | (c[pad] >> 8 & 255) * k / 256 << 8 | (c[pad] & 255) * k / 256;
  }
  if (t > 0 && t / 15 == frame) return true;
  frame = t / 15;
  for (int pad = 0; pad < 16; pad++) SMCPad.padColor(pad, c[pad]);
  SMCPad.show();
  return true;
}

static void show(int state) {
  static const uint32_t TROUBLE[] = { 0, 0, 0x201000, 0, 0x280000, 0x180018 };
  const uint32_t KEYS = 20, MARK = 90, CHOICE = 45;
  static uint32_t last[16];
  static bool ever;
  uint32_t c[16];
  if (showIntro()) {
    ever = false;
    return;
  }
  if (showSaver(state)) {
    ever = false;                                     // (all of it again afterwards)
    return;
  }
  bool blink = (millis() - (menuOpen ? menuSince : 0)) / 250 % 2 == 0;
  if (updater.total()) {                              // an update coming in: the pads fill up, pad 1 first
    uint32_t lit = (uint64_t)updater.received() * 16 / updater.total();
    for (int pad = 0; pad < 16; pad++) c[pad] = pad < (int)lit ? 0x303030 : pad == (int)lit && blink ? 0x101010 : 0;
    for (int pad = 0; pad < 16; pad++) SMCPad.padColor(pad, c[pad]);
    SMCPad.show();
    ever = false;
    return;
  }

  for (int pad = 0; pad < 16; pad++) {
    int n = pad - PRESET_PAD;                         // (the top row's preset)
    bool menuKey = oneMenuPad(pad);                   // always ours
    if (noteLight[pad] && !(noteOn & (1u << pad)) && millis() - noteAt[pad] >= 70) noteLight[pad] = 0;    // (seen, if short)
    if (taken & (1u << pad) && !menuKey && !(menuOpen && n >= 0)) c[pad] = color(takenColor[pad], 127);
    else if (menuOpen) {                                 // the current preset matches the other keys, and blinks
      c[pad] = n >= 0 && n != current ? presetColor(n, CHOICE) : presetColor(current, n >= 0 && blink ? MARK : KEYS);
    } else if (SMCPad.padPressure(pad) > TOUCHED) c[pad] = 0x404040;
    else if (TROUBLE[state]) c[pad] = blink ? TROUBLE[state] : 0;
    else if (noteLight[pad] && !menuKey) c[pad] = noteLight[pad] * 0x010101u;
    else if (n == current) c[pad] = presetColor(n, state == NOBODY ? 30 : MARK);
    else c[pad] = presetColor(current, state == NOBODY ? 10 : KEYS);
  }
  limit(c);
  if (fadeIn(c)) {
    ever = false;                                     // (all of it again afterwards)
    return;
  }
  if (ever && !memcmp(c, last, sizeof c)) return;
  for (int pad = 0; pad < 16; pad++) SMCPad.padColor(pad, c[pad]);
  SMCPad.show();
  memcpy(last, c, sizeof c);
  ever = true;
}

// one line an entry: ms  op  result  a  b (fw/usb/usb_host_br25.c says what each op's a and b are)
static void printLog() {
  smcpad_usbhost_log_t e;
  Serial.print("state "); Serial.print(smcpad_usbhost_state());
  Serial.print("  battery mV "); Serial.println(smcpad_battery_mv());
  for (uint32_t i = 0; smcpad_usbhost_log(i, &e); i++) {
    Serial.print(e.ms); Serial.print(' ');
    Serial.print((char)e.op); Serial.print(' ');
    Serial.print((int)e.r); Serial.print(' ');
    Serial.print((unsigned)e.a, HEX); Serial.print(' ');
    Serial.println((unsigned long)e.b, HEX);
  }
  Serial.println("end");
}

// the USB device driver's last events, oldest first: tag a b, in hex (fw/smcpad/usb/dcd_br25.c says what each tag's a and b
// are: 6n an OUT packet taken on endpoint n, 68+n one armed, 7n an IN packet loaded, 78+n one sent)
extern "C" uint32_t smcpad_usb_log(uint32_t *out, uint32_t max);
static void printUsbLog() {
  static uint32_t e[128];
  uint32_t n = smcpad_usb_log(e, 128);
  for (uint32_t i = 0; i < n; i++) {
    Serial.print(e[i] >> 24, HEX); Serial.print(' ');
    Serial.print(e[i] >> 12 & 0xFFF, HEX); Serial.print(' ');
    Serial.println(e[i] & 0xFFF, HEX);
  }
  Serial.println("end");
}

// One top-row pad held at power-on chooses its preset. Lit until it is let go, and it plays nothing.
static void chooseAtPowerOn() {
  int held = -1;
  for (int pad = 0; pad < 16; pad++) {
    if (SMCPad.padPressure(pad) <= TOUCHED) continue;
    if (held >= 0) return;
    held = pad;
  }
  if (held < PRESET_PAD) return;
  choosePreset(held - PRESET_PAD);
  SMCPad.padColor(held, 0x404040);
  SMCPad.show();
  for (uint32_t since = millis(); SMCPad.padPressure(held) > TOUCHED && millis() - since < 5000; ) delay(5);
  delay(20);
  smcpad_event_t e;
  while (SMCPad.read(e)) {}
}

void setup() {
  Serial.begin(115200);
  flashOps.key = chipKey();
  uint32_t copied = takeCopyResult();
  if ((copied & 0xFFFF0000u) == 0x5CD00000u) lastUpdate = copied & 0xFFFF ? 2 : 1;
  SMCPad.onPadPress(onPress);
  SMCPad.onPadRelease(onRelease);
  delay(150);                                         // the pads' first readings
  uint32_t since = millis();
  while (SMCPad.padPressure(DFU_PAD_A) > TOUCHED && SMCPad.padPressure(DFU_PAD_B) > TOUCHED) {
    SMCPad.padColor(DFU_PAD_A, 0x400040);
    SMCPad.padColor(DFU_PAD_B, 0x400040);
    SMCPad.show();
    delay(20);
    if (millis() - since > 1000) smcpad_enter_bootloader();
  }
  loadPresets();
  chooseAtPowerOn();
  smcpad_usbhost_enable(1);
  startIntro(intro);
}

void loop() {
  static int was = NOBODY;
  int state = link();
  if (state != was) {                                 // nothing held on one end belongs to the next
    sounding = pendingOff = 0;
    channelPressure = 0;
    talks = false;
    taken = noteOn = 0;
    memset(noteLight, 0, sizeof noteLight);
    if (memcmp(menuPads, storedMenu, 2)) setMenu(storedMenu);                   // (the FM-1 had set others)
    was = state;
    if (state == PLAYING) midi(0xB0, presets[current].channel, 123, 0);         // all notes off: one may hang from before an unplugging
  }
  SMCPad.update();
  if (bothHeld && !menuOpen && millis() - heldAt >= HOLD_MS) openMenu();
  if (menuOpen && millis() - menuSince >= MENU_MS) menuOpen = false;
  if (state == PLAYING || state == COMPUTER) {
    sendNoteOffs();
    if (presets[current].aftertouch == AT_PAD) sendPadPressure();
    sendChannelPressure();
  }
  readMidi(state == COMPUTER);
  if (updater.total() && millis() - updateAt >= UPDATE_QUIET_MS) updater.abandon();   // (its lights would stay up)
  if ((restorer.received(fwrestore::IMAGE) || restorer.received(fwrestore::INSTALLER)) && millis() - updateAt >= UPDATE_QUIET_MS)
    restorer.abandon();
  show(state);
  if (Serial.available()) {
    switch (Serial.read()) {
      case 'l': printLog(); break;
      case 'b': smcpad_enter_bootloader(); break;
      case 'v': Serial.print("Pocket Pad FM-1 "); Serial.println(FIRMWARE_VERSION); break;
      case 'u': printUsbLog(); break;
    }
  }
}
