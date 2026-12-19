#!/usr/bin/env python3
"""Print what the Pocket sends as a USB MIDI device: tools/listen.py [seconds]. A summary a pad at the end."""
import sys
import time

import mido

names = [n for n in mido.get_input_names() if "SMC-PAD" in n]
if not names:
    sys.exit(f"no Pocket among {mido.get_input_names()}")
end = time.time() + float(sys.argv[1] if len(sys.argv) > 1 else 30)
on, off, vel, at = {}, {}, {}, {}
with mido.open_input(names[0]) as p:
    print("listening on", names[0], flush=True)
    while time.time() < end:
        for m in p.iter_pending():
            if m.type == "note_on":
                on[m.note] = on.get(m.note, 0) + 1
                vel.setdefault(m.note, []).append(m.velocity)
            elif m.type == "note_off":
                off[m.note] = off.get(m.note, 0) + 1
            elif m.type == "polytouch":
                at[m.note] = max(at.get(m.note, 0), m.value)
                continue
            print(m, flush=True)
        time.sleep(0.002)
for n in sorted(on):
    print(f"pad {n - 35:2d} note {n}: on {on[n]} off {off.get(n, 0)} velocity {min(vel[n])}-{max(vel[n])} "
          f"pressure up to {at.get(n, 0)}")
print(f"{len(on)} of 16 pads; notes left on: {[n for n in on if on[n] != off.get(n, 0)]}")
