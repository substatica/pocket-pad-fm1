/* SPDX-License-Identifier: MPL-2.0
 * USB MIDI host for the SMC-PAD Pocket (JieLi BR25): see usb_host_br25.c. */
#ifndef USB_HOST_BR25_H
#define USB_HOST_BR25_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
    SMCPAD_USBHOST_DEVICE = 0,      /* the port is a device, as always (a computer, or nothing attached) */
    SMCPAD_USBHOST_SEARCHING,       /* a device is attached and the port is its host: being enumerated */
    SMCPAD_USBHOST_CONNECTED,       /* it takes MIDI: smcpad_usbmidi_write / _read talk to it */
    SMCPAD_USBHOST_FAILED,          /* it did not answer: tried again every few seconds */
    SMCPAD_USBHOST_NO_MIDI,         /* it answered and has no MIDI input: waits until it is unplugged */
};

typedef struct {
    uint32_t ms;                    /* when */
    uint8_t op;                     /* UH_LOG_* */
    int8_t r;                       /* a request's result: < 0 an error (-1 no answer, -2 stall, -3 timeout) */
    uint16_t a;
    uint32_t b;
} smcpad_usbhost_log_t;

void smcpad_usbhost_enable(int on);         /* off at start. On: become a host when a device is attached */
int smcpad_usbhost_state(void);             /* SMCPAD_USBHOST_* */
uint32_t smcpad_usbhost_device(void);       /* the attached device: VID << 16 | PID, 0 when unknown */
int smcpad_usbhost_log(uint32_t i, smcpad_usbhost_log_t *e);    /* entry i, 0 the oldest kept; 0 past the end */

/* for the runtime (smcpad_rt.c, smcpad_tusb.c), not for sketches */
extern volatile uint8_t smcpad_usbhost_on;  /* the controller is a host: TinyUSB must leave it alone */
void smcpad_usbhost_task(void);             /* from smcpad_yield() */
int smcpad_usbhost_write(const uint8_t packet[4]);
int smcpad_usbhost_read(uint8_t packet[4]);

#ifdef __cplusplus
}
#endif
#endif
