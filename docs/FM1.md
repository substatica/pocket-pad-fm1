# Supporting the Pocket in an FM-1 firmware

This is about a Pocket that runs SMC-PAD Pocket FM, not M-VAVE's firmware.
Everything here is optional. A firmware that does nothing gets notes and aftertouch from the pads, like from any MIDI controller, and
the Pocket sends it nothing else. A firmware that wants more can, over the same USB MIDI connection:

- find out that a Pocket is attached, and read its presets (channel and the note of each pad);
- set each pad's colour, or turn it off;
- switch presets, and be told when the player does;
- set what opens the preset menu on the pads, or turn it off.

The Pocket is the USB host and the FM-1 its device. Software on a computer can use all of this too.

Some lights always stay the Pocket's: the menu pad, if there is one of its own; the top row while the preset menu is open; and the blinking
trouble colours. What the other end lit, and the menu pads an FM-1 set, are forgotten when it is unplugged.

## Lights by notes

A note that a pad of the current preset plays, on the preset's channel, lights that pad white until its note-off (70 ms at
least). Its velocity is the brightness. Notes light nothing on a pad whose colour was taken over (below). Any firmware that sends its
sequencer's notes does this already, such as X0X with GLO > NOTES OUT on.

## SysEx

`F0 7D 50 50 <command> ... F7`, all numbers in hex.

| Message | Meaning |
|---|---|
| `06 <pad R G B> ...` | Takes over pads' colours, up to 17 in one message. Pad `01`..`10` (1 to 16), or `00` for all. R, G, B: `00`..`7F`; `00 00 00` is dark. |
| `07` | Gives all pads back to the Pocket. |
| `03 <preset 0..3>` | Switches to a preset at once. The answer is `43 <preset> <1: done, 0: refused>`. From an FM-1 it is not stored: the player's own choice is back at the next power-on. |
| `04 <pad> <2nd pad>` | Sets what opens the preset menu. One pad (`01`..`10`, then `00`): a tap opens it, and the pad plays nothing. Two pads: they play as always, and open it when held together for half a second. `00 00`: no menu, all pads play. The answer is `44 <pad> <1: done, 0: refused>`. From an FM-1 it lasts until it is unplugged; the player's own setting stays stored. |
| `01` | Asks for the presets. Only a Pocket answers, so this also tells whether one is attached. The answer is `41 07 <current 0..3> <menu pad, 0: none> <screen saver> <its delay> <palette: 4 x R G B> <4 presets> <2nd menu pad, 0: none> <intro at power-on, 0: none>`. A preset is `<channel 0..15> <aftertouch> <softest> <hardest velocity> <16 notes>`, pad 1 first. The `07` is the version: a later one only adds to the end, so accept `06` and up, and a longer answer (`06` has no intro byte). |

- `06` and `07` have no answer. A pad that was taken over does not turn white when it is hit either: the other end decides everything.
- Colours stay on their pads when the preset changes; the pads' notes may not. Whoever has sent one of these messages gets `43 <preset> 01` when a preset is
  chosen on the pads.
- The light is the square of the number: `40` gives a quarter of the light of `7F`, and below about `18` hardly any. A pad at rest
  is easy to see at `32`.
- The total light is limited to that of sixteen hit pads. Above it, all pads are dimmed alike.
- An FM-1 cannot change what is stored on the Pocket.
- The screen saver never covers colours that were taken over; every message and every note that lights a pad puts it off.

All pads dark, then pad 1 blue and pad 16 red: `F0 7D 50 50 06 00 00 00 00 01 00 00 7F 10 7F 00 00 F7`

Pads are numbered as on the Pocket: 1 to 4 in the bottom row, 13 to 16 in the top row. Send only what changes: the Pocket reads 64 USB
MIDI packets (192 bytes of SysEx) ahead, and drops what comes on top of that.

## Sending it

A SysEx goes out as USB MIDI packets of 3 bytes each. With a firmware's own function that queues one packet
(`cin | byte1 << 8 | byte2 << 16 | byte3 << 24`):

```c
static void pocket_send(const uint8_t *body, int len)    /* the command and what follows it */
{
    uint8_t m[4 + 69 + 1] = {0xF0, 0x7D, 0x50, 0x50};    /* 69: 06 with 17 pads */
    int i, n = 4;

    if (len > 69)
        return;
    while (len--)
        m[n++] = *body++;
    m[n++] = 0xF7;
    for (i = 0; i < n; i += 3) {
        int k = n - i < 3 ? n - i : 3;
        uint32_t cin = i + k == n ? 4u + (uint32_t)k : 4u;

        midi_out(cin | (uint32_t)m[i] << 8 | (uint32_t)(k > 1 ? m[i + 1] : 0) << 16 | (uint32_t)(k > 2 ? m[i + 2] : 0) << 24);
    }
}

pocket_send((const uint8_t[]){0x06, 5, 0, 0x40, 0x7F}, 5);    /* pad 5 light blue */
pocket_send((const uint8_t[]){0x03, 1}, 2);                   /* preset 2 */
```

All packets of one message must be queued in order, with no other MIDI between them except realtime bytes. After the Pocket is plugged in,
send `01` again: it forgets colours and who has spoken to it.
