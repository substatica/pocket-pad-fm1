// SPDX-License-Identifier: MIT
// The screen savers: each draws one picture of the 4x4 pads for a time. Integer arithmetic only.
#pragma once
#include <Arduino.h>

namespace savers {

enum { OFF, BREATHE, WAVES, CYCLE, FIRE, RAIN, SPARKLE, RIPPLES, PLASMA, COMET, MIX, KINDS };
const uint32_t FRAME_MS = 30, MIX_MS = 20000;
const uint32_t BRIGHTEST = 110;                 // of 255

// pad 0 is the bottom left, rows go up
static inline int x(int pad) { return pad & 3; }
static inline int y(int pad) { return pad >> 2; }

// a smooth wave: 0 at phase 0, 255 at phase 128
static uint32_t wave(uint32_t phase) {
  phase &= 255;
  uint32_t t = phase < 128 ? phase * 2 : 511 - phase * 2;
  return t * t * (765 - 2 * t) / 65025;
}

// hue 0..255 around the rainbow, v 0..255 as the eye sees it
static uint32_t rainbow(uint32_t hue, uint32_t v) {
  hue &= 255;
  v = min(v, 255u);
  uint32_t up = hue % 85 * 3, down = 255 - up, level = v * v / 255 * BRIGHTEST / 255;
  uint32_t r = hue < 85 ? down : hue < 170 ? 0 : up, g = hue < 85 ? up : hue < 170 ? down : 0, b = 255 - r - g;
  if (hue == 255) { r = 255; g = b = 0; }
  return r * level / 255 << 16 | g * level / 255 << 8 | b * level / 255;
}

static uint8_t level[16], hue[16];              // what Fire, Rain, Sparkle and Comet leave from frame to frame
static uint32_t frame;

static void fade(int by) { for (uint8_t &l : level) l = l > by ? l - by : 0; }

// How far the ring that left (cx, cy) is past a pad, in 1/16 pads
static int ring(int pad, int cx, int cy, int radius) {
  int dx = abs(x(pad) - cx) * 16, dy = abs(y(pad) - cy) * 16;
  return radius - (max(dx, dy) + min(dx, dy) * 3 / 8);    // near enough to the distance
}

static void draw(int kind, uint32_t t, uint32_t *c) {
  static const uint8_t SPIRAL[16] = { 0, 1, 2, 3, 7, 11, 15, 14, 13, 12, 8, 4, 5, 6, 10, 9 };
  static int cx, cy;
  for (int pad = 0; pad < 16; pad++) {
    switch (kind) {
      case BREATHE: c[pad] = rainbow(t / 120, 75 + wave(t / 16) * 180 / 255); break;
      case WAVES: c[pad] = rainbow(t / 60 + x(pad) * 10, 20 + wave(t / 8 - (x(pad) + y(pad)) * 40) * 235 / 255); break;
      case CYCLE: c[pad] = rainbow(t / 16 + (x(pad) + y(pad)) * 14, 200); break;
      case PLASMA:
        c[pad] = rainbow((wave(t / 22 + x(pad) * 34) + wave(t / 31 - y(pad) * 41) + wave(t / 43 + (x(pad) - y(pad)) * 27)) / 2 + t / 90, 220);
        break;
      case RIPPLES: {
        const uint32_t EACH = 1600;
        if (!pad && frame * FRAME_MS % EACH < FRAME_MS) { cx = random(4); cy = random(4); }
        int d = ring(pad, cx, cy, frame * FRAME_MS % EACH / 14);
        c[pad] = rainbow(frame * FRAME_MS / EACH * 47 + d, d < -16 || d > 48 ? 12 : d < 0 ? 255 + d * 15 : 255 - d * 5);
        break;
      }
    }
  }
  switch (kind) {
    case FIRE:
      if (frame % 2 == 0) {
        for (int pad = 15; pad >= 4; pad--) {           // the heat rises, spreads and cools
          int below = pad - 4, side = x(pad) == 0 ? below + 1 : x(pad) == 3 ? below - 1 : below + (random(2) ? 1 : -1);
          level[pad] = max((level[pad] + level[below] * 2 + level[side]) / 4 - (int)random(12, 80), 0);
        }
        for (int pad = 0; pad < 4; pad++) level[pad] = (level[pad] + (int)random(90, 256) * 3) / 4;
      }
      for (int pad = 0; pad < 16; pad++) {
        uint32_t h = level[pad], red = h * h / 255 * BRIGHTEST / 255;
        c[pad] = red << 16 | red * h / 255 * h / 255 * 120 / 255 << 8 | (h > 225 ? (h - 225) / 4 : 0);
      }
      return;
    case RAIN:
      fade(14);
      if (frame % 4 == 0) {
        for (int pad = 0; pad < 16; pad++) {            // (level 241 or more: a drop that is falling)
          if (pad >= 4 && level[pad] > 150 && level[pad] < 215 && level[pad - 4] < 100) { level[pad - 4] = 255; hue[pad - 4] = hue[pad]; }
        }
        int top = 12 + random(4);
        if (random(3) == 0 && level[top] < 60) { level[top] = 255; hue[top] = 125 + random(50); }
      }
      break;
    case SPARKLE:
      fade(7);
      if (random(5) == 0) {
        int pad = random(16);
        if (level[pad] < 40) { level[pad] = 255; hue[pad] = random(256); }
      }
      break;
    case COMET:
      fade(16);
      if (frame % 3 == 0) {
        uint32_t step = frame / 3 % 30;                 // in along the spiral, and out again
        int pad = SPIRAL[step < 16 ? step : 30 - step];
        level[pad] = 255;
        hue[pad] = frame * 2;
      }
      break;
    default: return;
  }
  for (int pad = 0; pad < 16; pad++) c[pad] = rainbow(hue[pad], level[pad]);
}

// The picture `kind` shows `t` ms after it started; true when there is a new one
static bool run(int kind, uint32_t t, uint32_t *c) {
  static int shown = OFF;
  static uint32_t at;
  bool mix = kind == MIX;
  if (mix) kind = 1 + t / MIX_MS % (MIX - 1);
  if (kind != shown || t < at) {
    shown = kind;
    frame = 0;
    memset(level, 0, sizeof level);
  } else if (t - at < FRAME_MS) return false;
  else frame++;
  at = t;
  draw(kind, t, c);
  return true;
}

}  // namespace savers
