// SPDX-License-Identifier: MIT
// The intros: what the pads show at power-on, in the palette's colours, before they go to work. Each draws one picture of
// the 4x4 pads for a moment after the start and then ends; the firmware then fades the pads' own lights in. Integer
// arithmetic only.
#pragma once
#include <Arduino.h>
#include "savers.h"

namespace intros {

enum { OFF, SWEEP, COUNT_IN, METER, DRUM, ARPEGGIO, KINDS };
const int COLORS = 4;                           // the palette's: one for each preset
const uint32_t BRIGHT = 80, LOUDEST = 110;      // a lit pad's strongest part, and a flash's, of 255
const uint32_t SWEEP_STEP = 120;                // Sweep: from one diagonal to the next
const uint32_t BEAT = 500;                      // Count-in: 120 beats a minute
const uint32_t HITS[2] = { 0, 650 };            // Drum hit: when the two hits come
const uint32_t ARP_STEP = 70;                   // Arpeggio: from one note to the next
// how long each lasts, in ms
const uint32_t LENGTH[KINDS] = { 0, (6 + COLORS + 1) * SWEEP_STEP, 4 * BEAT + 450, 2000, HITS[1] + 850, 16 * ARP_STEP + 500 };

using savers::x;                                // pad 0 is the bottom left, rows go up
using savers::y;

// A colour (R, G, B: 0..127) at a brightness: its strongest part at most `level`. Squared: LEDs are linear, eyes are not.
static uint32_t light(const uint8_t *rgb, uint32_t level) {
  uint32_t out = 0;
  for (int i = 0; i < 3; i++) {
    uint32_t c = rgb[i];
    out = out << 8 | (c * c * level + 127 * 127 / 2) / (127 * 127);
  }
  return out;
}

// The palette at `at`/16: colour at/16, blended into the next. `round`: the last blends into the first; else it stays.
static uint32_t blend(const uint8_t (*pal)[3], int at, uint32_t level, bool round) {
  int i = at / 16, j = i + 1, f = at % 16;
  if (round) i %= COLORS, j %= COLORS;
  else i = min(i, COLORS - 1), j = min(j, COLORS - 1);
  uint8_t mix[3];
  for (int k = 0; k < 3; k++) mix[k] = (pal[i][k] * (16 - f) + pal[j][k] * f) / 16;
  return light(mix, level);
}

// from `from` down to 0 in `ms`, quickly at first, as a struck sound does
static uint32_t decay(uint32_t t, uint32_t ms, uint32_t from) {
  if (t >= ms) return 0;
  uint32_t left = ms - t;
  return from * left / ms * left / ms;
}

// The picture `kind` shows `t` ms after it started, from the palette `pal`; false once it is over
static bool draw(int kind, uint32_t t, const uint8_t (*pal)[3], uint32_t *c) {
  static const uint8_t CLIMB[16] = { 0, 1, 2, 3, 7, 6, 5, 4, 8, 9, 10, 11, 15, 14, 13, 12 };     // Arpeggio's order
  if (kind <= OFF || kind >= KINDS || t >= LENGTH[kind]) return false;
  for (int pad = 0; pad < 16; pad++) {
    int px = x(pad), py = y(pad), at = 0;       // at: where in the palette, in 1/16 colours
    uint32_t v = 0;                             // how bright, 0: dark
    bool round = true;
    switch (kind) {
      case SWEEP: {                             // every colour in turn crosses the pads, bottom left to top right
        const int ALL = (COLORS + 1) * 16;      // in 1/16 steps: a colour each, then it fades
        int u = (int)(t * 16 / SWEEP_STEP) - (px + py) * 16;   // how far the sweep is past this pad's diagonal
        if (u > 0 && u < ALL) {
          at = u;
          round = false;
          v = u < 8 ? u * BRIGHT / 8 : u > ALL - 16 ? (ALL - u) * BRIGHT / 16 : BRIGHT;
        }
        break;
      }
      case COUNT_IN: {                          // a row a beat, bottom up, the first beat the strongest; all on the downbeat
        uint32_t beat = t / BEAT;
        at = py * 16;
        if (beat >= 4) v = decay(t - 4 * BEAT, LENGTH[COUNT_IN] - 4 * BEAT, LOUDEST);
        else if (py == (int)beat) v = 30 + decay(t % BEAT, 400, beat ? 55 : LOUDEST - 30);
        else if (py < (int)beat) v = 25;
        break;
      }
      case METER: {                             // each column a level meter's bar: it rises, dances and drops
        uint32_t env = t < 300 ? t * 256 / 300 : t > 1500 ? (2000 - t) * 256 / 500 : 256;
        uint32_t h = (savers::wave(t / 3 + px * 61) * 2 + savers::wave(t / 7 + px * 97 + 40)) / 3;    // 0..255
        int top = h * env / 256 * 64 / 255, bottom = py * 16;  // in 1/16 rows
        if (top > bottom) {
          at = (3 - py) * 16;                   // the palette from the top row down: the last colour at the bottom
          round = false;
          v = top >= bottom + 16 ? BRIGHT : (top - bottom) * BRIGHT / 16;
        }
        break;
      }
      case DRUM: {                              // a ring spreads from the middle like a struck drumhead; a softer hit after
        int dx = abs(2 * px - 3) * 8, dy = abs(2 * py - 3) * 8;    // from the middle, in 1/16 pads
        int d = max(dx, dy) + min(dx, dy) * 3 / 8;                 // near enough to the distance
        for (int h = 0; h < 2; h++) {
          if (t < HITS[h]) continue;
          uint32_t since = t - HITS[h];
          int off = abs((int)(since * 16 / 200) - d);               // the ring: a pad further every 200 ms
          uint32_t w = off < 12 ? decay(since, 850, h ? BRIGHT - 20 : LOUDEST) * (12 - off) / 12 : 0;
          if (w > v) {
            v = w;
            at = (h + (d > 30 ? 2 : d > 20 ? 1 : 0)) * 16;     // a colour for the middle, the edges and the corners
          }
        }
        break;
      }
      case ARPEGGIO: {                          // the notes climb the pads one by one, then all of them as a chord
        int step = 0;
        while (CLIMB[step] != pad) step++;
        const uint32_t CHORD = 16 * ARP_STEP;
        at = step * 4;
        if (t >= CHORD) v = decay(t - CHORD, LENGTH[ARPEGGIO] - CHORD, LOUDEST);
        else if (t >= step * ARP_STEP) v = 18 + decay(t - step * ARP_STEP, 350, BRIGHT);
        break;
      }
    }
    c[pad] = v ? blend(pal, at, v, round) : 0;
  }
  return true;
}

}  // namespace intros
