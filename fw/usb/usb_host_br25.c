/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 Kerem Kilic (Ellic Studio)
 * Copyright (C) 2026 Adrien Tibi (Recursive Field Instruments)
 * The control transfers, the enumeration and the OUT endpoint's handling are ported to the BR25 from the FM-1's
 * usb_host.c (felucca-bsp, with flutter's changes); see NOTICE. The role switch is new.
 *
 * USB MIDI host on the BR25's one USB port, next to TinyUSB's device driver (dcd_br25.c).
 *
 * The port is always a device at first, so a computer, the 1200-baud touch and the bootloader work as before. With
 * smcpad_usbhost_enable(1), while no computer uses the port, the D+ pull-up is let go for about 25 ms every 2 s:
 *   D+ low             nothing is attached, or a computer is: the pull-up comes back
 *   D+ high, D- low    something else pulls D+ up, a full-speed device: the port becomes its host
 * The port goes back to being a device when the attached one is unplugged.
 *
 * As a host the controller is polled from smcpad_yield() with its interrupt off: one context, nothing to mask.
 * Finding the device blocks (up to about 5 s when it does not answer), MIDI does not.
 *   host EP1   OUT to the device's MIDI input      host EP2   IN from its MIDI output
 *
 * Register sequences follow JieLi's own BR25 host code (usb_h_sie_init, usb_h_ep_config in cpu.a, disassembled);
 * the BR25's quirks are the base's docs/usb-br25.md: MaxP is 0xFF, and a DMA address is written for every packet.
 * Not driven: VBUS. The Pocket has no 5 V to give; each end runs on its own battery or supply. */
#include <string.h>
#include "usb_host_br25.h"
#include "usb_host_desc.h"

#ifdef UH_TEST
#include "uh_test_hw.h"                 /* tests/: a model of the controller and of a device */
#else
#include "tusb.h"
#include "device/dcd.h"
#include "smcpad_rt.h"
#include "smcpad_spin.h"

#define REG32(a)            (*(volatile uint32_t *)(a))
#define USB_CON0            REG32(0x1E1800)
#define USB_CON1            REG32(0x1E1804)
#define USB_EP_CNT(n)       REG32(0x1E1808 + 4u * (n))
#define USB_EP0_ADR         REG32(0x1E181C)
#define USB_EP_TADR(n)      REG32(0x1E1820 + 8u * ((n) - 1u))
#define USB_EP_RADR(n)      REG32(0x1E1824 + 8u * ((n) - 1u))
#define USB_IO_CON0         REG32(0x1E5100)
#define IRQ_USB_CTRL_IDX    9
#define SIE_SPIN_LIMIT      SMCPAD_SPIN(20000u)

extern void bit_clr_ie(unsigned char index);
extern void bit_set_ie(unsigned char index);
extern void clr_wdt(void);

/* CON1 carries one SIE register access at a time: address << 8 | data, bit 14 = read, bit 15 = done */
static void sie_wr(uint32_t reg, uint32_t v)
{
    USB_CON1 = reg << 8 | (v & 0xFFu);
    for (uint32_t n = 0; !(USB_CON1 & (1u << 15)) && n < SIE_SPIN_LIMIT; n++) {
    }
}
static uint32_t sie_rd(uint32_t reg)
{
    USB_CON1 = reg << 8 | (1u << 14);
    for (uint32_t n = 0; !(USB_CON1 & (1u << 15)) && n < SIE_SPIN_LIMIT; n++) {
    }
    return USB_CON1 & 0xFFu;
}

/* D+ (2) and D- (1) as they are on the wire */
static uint32_t hw_line(void) { return (USB_CON0 >> 16) & 3u; }
static void hw_ep0(void *p, uint32_t n) { USB_EP0_ADR = (uint32_t)p; USB_EP_CNT(0) = n; }
static void hw_tx(uint32_t ep, void *p, uint32_t n) { USB_EP_TADR(ep) = (uint32_t)p; USB_EP_CNT(ep) = n; }
static void hw_rx(uint32_t ep, void *p) { USB_EP_RADR(ep) = (uint32_t)p; }
static uint32_t hw_ms(void) { return smcpad_millis(); }
static void hw_idle(void) { clr_wdt(); }

#define IO_DPPD             (1u << 4)
#define IO_DMPD             (1u << 5)
#define IO_DPPU             (1u << 6)
#define IO_DPDIE            (1u << 9)
#define IO_DMDIE            (1u << 10)

/* the probe: the device's pull-up off and the host's pull-downs on, and back. The SIE stays a device */
static void hw_probe_begin(void)
{
    USB_IO_CON0 &= ~IO_DPPU;
    USB_IO_CON0 |= IO_DPPD | IO_DMPD;
}
static void hw_probe_end(void)
{
    USB_IO_CON0 &= ~(IO_DPPD | IO_DMPD);
    USB_IO_CON0 |= IO_DPPU;
}

static uint32_t io_con0_dev;                /* the pins as the device driver had them */

static void uh_wait(uint32_t ms);

/* device -> host. TinyUSB first hears that it was unplugged, while the controller is still a device */
static void hw_host_begin(void)
{
    dcd_event_bus_signal(0, DCD_EVENT_UNPLUGGED, false);
    tud_task();
    bit_clr_ie(IRQ_USB_CTRL_IDX);
    smcpad_usbhost_on = 1;
    io_con0_dev = USB_IO_CON0 & ~(IO_DPPD | IO_DMPD);
}
static void hw_host_reset(void)             /* usb_h_sie_init: the pins, then the PHY and the SIE as an A-device */
{
    USB_CON0 = 0;
    USB_CON1 = 0;
    USB_IO_CON0 = 0;
    USB_IO_CON0 |= IO_DPDIE | IO_DMDIE | IO_DPPD | IO_DMPD;
    uh_wait(25);
    USB_CON0 |= 0x25u;                      /* PHY_ON, NRST, VBUS; CID 0 */
    uh_wait(25);
}
static void hw_host_end(void)               /* host -> device: as tusb_init() leaves it */
{
    USB_CON0 = 0;
    USB_CON1 = 0;
    USB_IO_CON0 = io_con0_dev & ~IO_DPPU;
    uh_wait(10);
    smcpad_usbhost_on = 0;
    dcd_init(0, NULL);
    bit_set_ie(IRQ_USB_CTRL_IDX);
}

extern volatile uint32_t smcpad_usb_bus_resets;     /* dcd_br25.c */
/* what TinyUSB thinks: 1 connected, 2 suspended, 4 configured. It may never hear of an unplugging (no VBUS to see) */
static uint32_t hw_usbd(void)
{
    return (tud_connected() ? 1u : 0u) | (tud_suspended() ? 2u : 0u) | (tud_mounted() ? 4u : 0u);
}
static void hw_forget_computer(void)
{
    dcd_event_bus_signal(0, DCD_EVENT_UNPLUGGED, false);
    tud_task();
}
static uint32_t hw_frame(void)              /* the last frame number a computer sent (as a device) */
{
    uint32_t f;

    bit_clr_ie(IRQ_USB_CTRL_IDX);           /* (one CON1 for the interrupt and for us) */
    f = sie_rd(0x0C) | (sie_rd(0x0D) & 7u) << 8;
    bit_set_ie(IRQ_USB_CTRL_IDX);
    return f;
}
static uint32_t hw_bus_resets(void) { return smcpad_usb_bus_resets; }
#endif

enum {                                      /* SIE registers: JieLi's order of the MUSB's */
    S_FADDR = 0x00, S_POWER = 0x01, S_INTRTX1E = 0x07, S_INTRTX2E = 0x08, S_INTRRX1E = 0x09, S_INTRRX2E = 0x0A,
    S_INTRUSBE = 0x0B, S_FRAME1 = 0x0C, S_FRAME2 = 0x0D, S_INDEX = 0x0E, S_DEVCTL = 0x0F, S_TXMAXP = 0x10,
    S_CSR0 = 0x11, S_TXCSR1 = 0x11, S_TXCSR2 = 0x12, S_RXMAXP = 0x13, S_RXCSR1 = 0x14, S_RXCSR2 = 0x15,
    S_COUNT0 = 0x16, S_RXCOUNT1 = 0x16, S_RXCOUNT2 = 0x17, S_TXTYPE = 0x18, S_TXINTERVAL = 0x19, S_RXTYPE = 0x1A,
    S_RXINTERVAL = 0x1B,
};

#define PROBE_EVERY_MS      2000u           /* between looks, and after a computer's last bus reset */
#define PROBE_SETTLE_MS     4u              /* D+ falls through the pull-downs */
#define PROBE_STEADY_MS     20u             /* a device's level held this long */
#define RETRY_MS            3000u           /* a device that did not answer is tried again */
#define ROOT_TRIES          5u
#define MAX_ERRORS          16u
#define TX_TIMEOUT_MS       2000u           /* a device may be busy (an FM-1 loading); then it is found again */
#define GONE_LOOKS          10u             /* one look a millisecond; a packet's end (SE0) lasts 170 ns */
#define COMPUTER_GONE_MS    100u            /* a computer sends a frame every millisecond; these many without one */
#define TXQ                 128u            /* a power of two, as RXQ */
#define RXQ                 64u

volatile uint8_t smcpad_usbhost_on;

static uint8_t ep0buf[64 + 4] __attribute__((aligned(4)));
static uint8_t txbuf[64 + 4] __attribute__((aligned(4)));
static uint8_t rxbuf[64 + 4] __attribute__((aligned(4)));      /* (the DMA may write past a packet's end) */
static uint8_t cfgbuf[1024];                /* an FM-1's composite configuration can have MIDI last */

static struct {
    uint8_t enabled, state, probing, idle, steady;
    uint8_t in_ep, out_mps, tx_count, tx_errors, rx_errors;
    uint32_t probe_ms, retry_ms, tick_ms, tx_ms, resets, device;
    uint32_t tx_w, tx_r, rx_w, rx_r;
    uint32_t frame, frame_ms, frame_tick, frames;
    uint8_t had_computer, probe_line;
} uh;
static uint8_t txq[TXQ][4], rxq[RXQ][4];

/* ------------------------------------------------------------------ the log: kept in RAM across the switch back to a
 * device, so that a computer plugged in afterwards (with the pad left on) can read what happened */
#define LOG_N   96u
static smcpad_usbhost_log_t log_buf[LOG_N];
static uint32_t log_n;

static void ulog(uint32_t op, int r, uint32_t a, uint32_t b)
{
    smcpad_usbhost_log_t *e = &log_buf[log_n++ % LOG_N];

    e->ms = hw_ms();
    e->op = (uint8_t)op;
    e->r = (int8_t)r;
    e->a = (uint16_t)a;
    e->b = b;
}
int smcpad_usbhost_log(uint32_t i, smcpad_usbhost_log_t *e)
{
    uint32_t first = log_n > LOG_N ? log_n - LOG_N : 0;

    if (first + i >= log_n) {
        return 0;
    }
    *e = log_buf[(first + i) % LOG_N];
    return 1;
}

/* ------------------------------------------------------------------ control transfers (blocking) */

static void uh_wait(uint32_t ms)
{
    uint32_t t = hw_ms();

    while (hw_ms() - t < ms) {
        hw_idle();
    }
}

/* CSR0 until all of `set` is set and all of `clr` clear: 0, or -1 no answer, -2 a stall, -3 a timeout */
static int uh_csr0(uint32_t set, uint32_t clr)
{
    uint32_t t = hw_ms(), v;

    for (;;) {
        v = sie_rd(S_CSR0);
        if (v & 0x04u) {                    /* RxStall */
            sie_wr(S_CSR0, 0);
            return -2;
        }
        if (v & 0x10u) {                    /* Error: three tries without an answer */
            sie_wr(S_CSR0, 0);
            return -1;
        }
        if ((v & set) == set && !(v & clr)) {
            return 0;
        }
        if (hw_ms() - t > 500u) {
            return -3;
        }
        hw_idle();
    }
}

/* One control transfer without an OUT data stage: the bytes read into out, or < 0 */
static int uh_ctl(uint32_t addr, uint32_t rt, uint32_t rq, uint32_t val, uint32_t idx, uint32_t len, uint8_t *out,
                  uint32_t mps)
{
    uint32_t got = 0, n, spin;
    int r;

    sie_wr(S_FADDR, addr);
    sie_wr(S_INDEX, 0);
    ep0buf[0] = (uint8_t)rt;
    ep0buf[1] = (uint8_t)rq;
    ep0buf[2] = (uint8_t)val;
    ep0buf[3] = (uint8_t)(val >> 8);
    ep0buf[4] = (uint8_t)idx;
    ep0buf[5] = (uint8_t)(idx >> 8);
    ep0buf[6] = (uint8_t)len;
    ep0buf[7] = (uint8_t)(len >> 8);
    hw_ep0(ep0buf, 8);
    sie_wr(S_CSR0, 0x0Au);                  /* SetupPkt | TxPktRdy */
    if ((r = uh_csr0(0, 0x02u)) < 0) {
        return r;
    }
    if (!len || !(rt & 0x80u)) {
        sie_wr(S_CSR0, 0x60u);              /* status: StatusPkt | ReqPkt (an empty IN) */
        if ((r = uh_csr0(0x01u, 0)) >= 0) {
            sie_wr(S_CSR0, 0);
        }
        return r;
    }
    while (got < len) {
        hw_ep0(ep0buf, 0);                  /* (the DMA pointer moves with every packet) */
        sie_wr(S_CSR0, 0x20u);              /* ReqPkt */
        if ((r = uh_csr0(0x01u, 0)) < 0) {
            return r;
        }
        n = sie_rd(S_COUNT0);
        for (spin = 0; !n && spin < 400u; spin++) {
            n = sie_rd(S_COUNT0);           /* (BR25: the count can come after RxPktRdy) */
        }
        if (n > 64u) {
            n = 64u;
        }
        if (got + n > len) {
            n = len - got;
        }
        memcpy(out + got, ep0buf, n);
        sie_wr(S_CSR0, 0);                  /* the packet taken */
        got += n;
        if (n < mps) {
            break;
        }
    }
    hw_ep0(ep0buf, 0);
    sie_wr(S_CSR0, 0x42u);                  /* status: StatusPkt | TxPktRdy (an empty OUT) */
    r = uh_csr0(0, 0x02u);
    return r < 0 ? r : (int)got;
}

/* ------------------------------------------------------------------ enumeration */

enum { FOUND_NOTHING, FOUND_NO_MIDI, FOUND_MIDI };

/* The device at address 0, just reset: its address, its configuration, its MIDI interface selected */
static int uh_enumerate(uh_midi_t *m)
{
    uint8_t d[18];
    uint32_t mps, total;
    int r;

    r = uh_ctl(0, 0x80, 6, 0x0100, 0, 8, d, 8);
    ulog('d', r, r >= 8 ? d[7] : 0, r >= 8 ? d[4] : 0);
    if (r < 8) {
        return FOUND_NOTHING;
    }
    mps = d[7] == 16u || d[7] == 32u || d[7] == 64u ? d[7] : 8u;
    r = uh_ctl(0, 0x00, 5, 1, 0, 0, 0, mps);                    /* SET_ADDRESS 1 */
    ulog('a', r, 1, 0);
    if (r < 0) {
        return FOUND_NOTHING;
    }
    uh_wait(10);
    r = uh_ctl(1, 0x80, 6, 0x0100, 0, 18, d, mps);
    if (r == 18) {
        uh.device = (uint32_t)(d[8] | d[9] << 8) << 16 | (uint32_t)(d[10] | d[11] << 8);
    }
    ulog('D', r, 0, uh.device);
    if (r < 0) {
        return FOUND_NOTHING;
    }
    r = uh_ctl(1, 0x80, 6, 0x0200, 0, 9, cfgbuf, mps);
    total = r >= 9 ? (uint32_t)(cfgbuf[2] | cfgbuf[3] << 8) : 0u;
    ulog('c', r, total, 0);
    if (total < 9u) {
        return FOUND_NOTHING;
    }
    if (total > sizeof cfgbuf) {
        total = sizeof cfgbuf;
    }
    r = uh_ctl(1, 0x80, 6, 0x0200, 0, total, cfgbuf, mps);
    ulog('C', r < 0 ? r : 0, r < 0 ? 0 : (uint32_t)r, 0);
    if (r < 9) {
        return FOUND_NOTHING;
    }
    uh_parse_midi(cfgbuf, (uint32_t)r, m);
    ulog('m', m->out_ep ? 0 : -1, (uint32_t)m->iface << 8 | m->alt,
         (uint32_t)m->out_ep << 24 | (uint32_t)m->out_mps << 16 | (uint32_t)m->in_ep << 8 | m->in_mps);
    if (!m->out_ep) {
        return FOUND_NO_MIDI;
    }
    r = uh_ctl(1, 0x00, 9, m->cfg, 0, 0, 0, mps);               /* SET_CONFIGURATION */
    ulog('s', r, m->cfg, 0);
    if (r < 0) {
        return FOUND_NOTHING;
    }
    if (m->alt) {
        r = uh_ctl(1, 0x01, 11, m->alt, m->iface, 0, 0, mps);   /* SET_INTERFACE */
        ulog('i', r, m->alt, m->iface);
        if (r < 0) {
            return FOUND_NOTHING;
        }
    }
    return FOUND_MIDI;
}

/* The endpoints, as usb_h_ep_config: TXCSR2 0, and IN and OUT on different host endpoints */
static void uh_start(const uh_midi_t *m)
{
    uh.out_mps = (uint8_t)m->out_mps;
    uh.in_ep = m->in_ep;
    uh.tx_count = uh.tx_errors = uh.rx_errors = 0;
    uh.tx_r = uh.tx_w = uh.rx_r = uh.rx_w = 0;
    sie_wr(S_FADDR, 1);
    sie_wr(S_INDEX, 1);
    hw_tx(1, txbuf, 0);
    sie_wr(S_TXMAXP, 0xFF);
    sie_wr(S_TXCSR1, 0x48u);                /* ClrDataTog | FlushFIFO */
    sie_wr(S_TXCSR2, 0);
    sie_wr(S_TXTYPE, (uint32_t)m->out_type << 4 | m->out_ep);
    sie_wr(S_TXINTERVAL, m->out_type == 3u ? m->out_interval : 0u);
    if (uh.in_ep) {
        sie_wr(S_INDEX, 2);
        hw_rx(2, rxbuf);
        sie_wr(S_RXMAXP, 0xFF);
        sie_wr(S_RXCSR1, 0x90u);            /* ClrDataTog | FlushFIFO */
        sie_wr(S_RXCSR2, 0);
        sie_wr(S_RXTYPE, (uint32_t)m->in_type << 4 | m->in_ep);
        sie_wr(S_RXINTERVAL, m->in_type == 3u ? m->in_interval : 0u);
        sie_wr(S_RXCSR1, 0x20u);            /* ReqPkt */
    }
}

static int line_gone(void)                  /* blocking: 10 ms of a quiet line */
{
    for (uint32_t i = 0; i < GONE_LOOKS; i++) {
        if (hw_line()) {
            return 0;
        }
        uh_wait(1);
    }
    return 1;
}

static void uh_back_to_device(void)
{
    ulog('U', 0, uh.state, 0);
    hw_host_end();
    uh.state = SMCPAD_USBHOST_DEVICE;
    uh.tx_count = 0;
    uh.tx_r = uh.tx_w;
    uh.probing = 0;
    uh.probe_ms = hw_ms();
    uh.device = 0;
}

/* The port made a host, the bus reset, the device found. Frames have to go out before it is asked anything: on the FM-1
 * none did after a session's first reset, so a reset without them is done again */
static void uh_connect(void)
{
    uh_midi_t m;
    uint32_t t, f0, f1;
    int found = FOUND_NOTHING;

    uh.state = SMCPAD_USBHOST_SEARCHING;
    uh.device = 0;
    hw_host_reset();
    sie_wr(S_INTRUSBE, 0);
    sie_wr(S_INTRTX1E, 0);
    sie_wr(S_INTRTX2E, 0);
    sie_wr(S_INTRRX1E, 0);
    sie_wr(S_INTRRX2E, 0);
    sie_wr(S_FADDR, 0);
    sie_wr(S_DEVCTL, 0x03u);                /* session, host request */
    for (t = 0; t < 500u && !(sie_rd(S_DEVCTL) & 0x40u); t++) {
        uh_wait(1);                         /* FSDev: the controller sees a full-speed device */
    }
    ulog('H', t < 500u ? 0 : -3, sie_rd(S_DEVCTL), hw_line());
    for (t = 0; t < ROOT_TRIES && found == FOUND_NOTHING; t++) {
        sie_wr(S_POWER, 0x08u);             /* bus reset */
        uh_wait(50);
        sie_wr(S_POWER, 0);
        uh_wait(100u << t);                 /* (some devices need long after it) */
        if (line_gone()) {
            break;
        }
        f0 = sie_rd(S_FRAME1) | (sie_rd(S_FRAME2) & 7u) << 8;
        uh_wait(3);
        f1 = sie_rd(S_FRAME1) | (sie_rd(S_FRAME2) & 7u) << 8;
        ulog('r', 0, sie_rd(S_DEVCTL), (f1 - f0) & 0x7FFu);
        if (f0 == f1) {
            continue;
        }
        found = uh_enumerate(&m);
    }
    uh.idle = 0;
    uh.retry_ms = uh.tick_ms = hw_ms();
    if (found == FOUND_MIDI) {
        uh_start(&m);
        uh.state = SMCPAD_USBHOST_CONNECTED;
    } else {
        uh.state = found == FOUND_NO_MIDI ? SMCPAD_USBHOST_NO_MIDI : SMCPAD_USBHOST_FAILED;
    }
    ulog('=', 0, uh.state, 0);
}

/* ------------------------------------------------------------------ MIDI */

static void uh_lost(int why, uint32_t csr)  /* it stopped taking packets: found again from the start, at once */
{
    ulog('L', why, csr, uh.tx_w - uh.tx_r);
    uh.tx_count = 0;
    uh.tx_r = uh.tx_w;
    uh.state = SMCPAD_USBHOST_FAILED;
    uh.retry_ms = hw_ms() - RETRY_MS;
}

/* A packet's events stay in the queue until the device took it */
static void uh_tx(void)
{
    uint32_t csr, n;

    if (!uh.tx_count && uh.tx_r == uh.tx_w) {
        return;
    }
    sie_wr(S_INDEX, 1);
    if (uh.tx_count) {
        csr = sie_rd(S_TXCSR1);
        if (csr & 0x20u) {                  /* RxStall */
            uh_lost(-2, csr);
            return;
        }
        if (hw_ms() - uh.tx_ms > TX_TIMEOUT_MS) {
            uh_lost(-3, csr);
            return;
        }
        if (csr & 0x84u) {                  /* Error / NAK limit: the same packet again, its toggle kept */
            if ((csr & 0x04u) && ++uh.tx_errors >= MAX_ERRORS) {
                uh_lost(-1, csr);
                return;
            }
            sie_wr(S_TXCSR1, 0x01u);
            return;
        }
        if (csr & 0x03u) {                  /* not taken yet */
            return;
        }
        uh.tx_r += uh.tx_count;
        uh.tx_count = uh.tx_errors = 0;
    }
    for (n = 0; uh.tx_r + n != uh.tx_w && 4u * n + 4u <= uh.out_mps; n++) {
        memcpy(txbuf + 4u * n, txq[(uh.tx_r + n) % TXQ], 4);
    }
    if (n) {
        uh.tx_count = (uint8_t)n;
        uh.tx_ms = hw_ms();
        hw_tx(1, txbuf, 4u * n);
        sie_wr(S_TXCSR1, 0x01u);            /* TxPktRdy */
    }
}

/* The device's own MIDI. Its errors only end this direction: what the pad is for is the other one */
static void uh_rx(void)
{
    uint32_t csr, n, i, spin;

    if (!uh.in_ep) {
        return;
    }
    sie_wr(S_INDEX, 2);
    csr = sie_rd(S_RXCSR1);
    if (csr & 0x4Cu) {                      /* RxStall / Error / DataError */
        if ((csr & 0x40u) || ++uh.rx_errors >= MAX_ERRORS) {
            ulog('R', -1, csr, 0);
            uh.in_ep = 0;
            sie_wr(S_RXCSR1, 0);
            return;
        }
        sie_wr(S_RXCSR1, 0x20u);
        return;
    }
    if (!(csr & 0x01u)) {
        if (!(csr & 0x20u)) {
            sie_wr(S_RXCSR1, 0x20u);
        }
        return;
    }
    n = sie_rd(S_RXCOUNT1) | (sie_rd(S_RXCOUNT2) & 7u) << 8;
    for (spin = 0; !n && (csr & 0x02u) && spin < 400u; spin++) {
        n = sie_rd(S_RXCOUNT1) | (sie_rd(S_RXCOUNT2) & 7u) << 8;
    }
    if (n > 64u) {
        n = 64u;
    }
    for (i = 0; i + 4u <= n; i += 4u) {
        if ((rxbuf[i] & 15u) && uh.rx_w - uh.rx_r < RXQ) {      /* (nobody reading: the newest are dropped) */
            memcpy(rxq[uh.rx_w++ % RXQ], rxbuf + i, 4);
        }
    }
    uh.rx_errors = 0;
    hw_rx(2, rxbuf);
    sie_wr(S_RXCSR1, 0x10u);                /* the packet released, the next asked for */
    sie_wr(S_RXCSR1, 0x20u);
}

int smcpad_usbhost_write(const uint8_t packet[4])
{
    if (uh.state != SMCPAD_USBHOST_CONNECTED || uh.tx_w - uh.tx_r >= TXQ) {
        return 0;
    }
    memcpy(txq[uh.tx_w++ % TXQ], packet, 4);
    uh_tx();                                /* now, not at the next yield */
    return 1;
}

int smcpad_usbhost_read(uint8_t packet[4])
{
    if (uh.state != SMCPAD_USBHOST_CONNECTED || uh.rx_r == uh.rx_w) {
        return 0;
    }
    memcpy(packet, rxq[uh.rx_r++ % RXQ], 4);
    return 1;
}

/* ------------------------------------------------------------------ the role */

void smcpad_usbhost_enable(int on) { uh.enabled = on != 0; }
int smcpad_usbhost_state(void) { return uh.state; }
uint32_t smcpad_usbhost_device(void) { return uh.device; }

/* Is a computer at the other end and awake? Its frames say so. Until they were seen to count (frames), TinyUSB's word */
static int computer(uint32_t now)
{
    uint32_t f, u;
    int here;

    if (now != uh.frame_tick) {
        uh.frame_tick = now;
        f = hw_frame();
        if (f != uh.frame) {
            uh.frame = f;
            uh.frame_ms = now;
            uh.frames++;
        }
    }
    u = hw_usbd();
    here = uh.frames >= 100u ? now - uh.frame_ms < COMPUTER_GONE_MS : (u & 3u) == 1u;
    if (here != uh.had_computer) {
        uh.had_computer = (uint8_t)here;
        ulog('F', 0, here, u);
    }
    return here;
}

static void probe_task(uint32_t now)        /* as a device: is something else pulling D+ up? Never blocks */
{
    if (uh.probing) {
        if (now - uh.probe_ms < PROBE_SETTLE_MS || now == uh.tick_ms) {
            return;
        }
        uh.tick_ms = now;
        if (hw_line() == 2u) {              /* D+ high, D- low: a full-speed device (a charger can hold both high) */
            if (++uh.steady < PROBE_STEADY_MS) {
                return;
            }
            uh.probing = 0;
            ulog('P', 0, 2, 0);
            hw_host_begin();
            uh_connect();
            return;
        }
        uh.probing = 0;
        uh.probe_ms = now;
        if (uh.probe_line != hw_line() + 1u) {          /* (logged when it changes) */
            uh.probe_line = (uint8_t)(hw_line() + 1u);
            ulog('p', 0, hw_line(), uh.steady);
        }
        hw_probe_end();
        return;
    }
    if (hw_bus_resets() != uh.resets) {     /* a computer is at it */
        uh.resets = hw_bus_resets();
        uh.probe_ms = now;
    }
    if (computer(now)) {
        uh.probe_ms = now;
    }
    if (uh.enabled && now - uh.probe_ms >= PROBE_EVERY_MS) {
        uh.probing = 1;
        uh.steady = 0;
        uh.probe_ms = uh.tick_ms = now;
        if (hw_usbd()) {
            hw_forget_computer();
        }
        hw_probe_begin();
    }
}

void smcpad_usbhost_task(void)
{
    uint32_t now = hw_ms();

    if (!smcpad_usbhost_on) {
        probe_task(now);
        return;
    }
    if (uh.state == SMCPAD_USBHOST_CONNECTED) {
        uh_tx();
    }
    if (now == uh.tick_ms) {
        return;
    }
    uh.tick_ms = now;
    if (hw_line()) {
        uh.idle = 0;
    } else if (++uh.idle >= GONE_LOOKS) {
        uh_back_to_device();                /* unplugged */
        return;
    }
    if (!uh.enabled) {
        uh_back_to_device();
        return;
    }
    if (uh.state == SMCPAD_USBHOST_CONNECTED) {
        uh_rx();
    } else if (uh.state == SMCPAD_USBHOST_FAILED && now - uh.retry_ms >= RETRY_MS) {
        uh_connect();
    }
}
