/* A model of the BR25's USB controller as a host, of the line, and of a device on it, for usb_host_br25.c (UH_TEST).
 * It checks the driver's sequences against what the model says the MUSB does. It is not the chip: it cannot find a
 * wrong belief about the hardware. */
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>

static uint32_t sim_ms;
static struct {                         /* the device */
    int attached;                       /* pulls D+ up */
    int computer;                       /* what is attached is a computer instead: pulls both down */
    int silent;                         /* 1: answers nothing (an SIE without its 5 V) */
    int no_sof;                         /* bus resets after which no frames go out */
    int stall_in;                       /* its IN endpoint stalls */
    int nak_ms;                         /* it takes an OUT packet only after that long */
    const uint8_t *cfg; uint32_t cfg_len;
    uint8_t addr, new_addr, config;
    uint8_t setup[8]; uint32_t pos;
    uint8_t out[4096]; uint32_t out_n, out_pkts;
    const uint8_t *in; uint32_t in_n;
    int resets;
} dev;
static struct {                         /* the controller */
    uint8_t reg[32], ix[5][16];         /* ix: registers 0x10..0x1F, by endpoint */
    int host, probe, pullup, powered;
    uint8_t *ep0; uint32_t ep0_n;
    uint8_t *tx; uint32_t tx_n;
    uint8_t *rx;
    uint32_t tx_at, frames;
    int tx_tog, dev_tog;
} hw;
static uint32_t sim_resets; static int sim_computer, dev_inits;
#define FAIL(...) (printf("FAIL line %d: ", __LINE__), printf(__VA_ARGS__), puts(""), exit(1))

static uint32_t hw_line(void)
{
    if (dev.computer) return hw.pullup ? 2u : 0u;
    if (dev.attached || hw.pullup) return 2u;
    return 0u;
}
static int dev_answers(void) { return dev.attached && !dev.computer && !dev.silent && hw.reg[0] == dev.addr; }

static void model_ep0(uint32_t v)
{
    static const uint8_t DD[18] = {18, 1, 0, 2, 0xEF, 2, 1, 64, 0x53, 0x43, 0x31, 0x46, 0, 1, 1, 2, 0, 1};
    uint8_t *c = &hw.ix[0][1];
    if (v == 0x0Au) {                   /* SETUP */
        if (hw.ep0_n != 8) FAIL("SETUP of %u bytes", hw.ep0_n);
        if (!dev_answers()) { *c = 0x10; return; }
        memcpy(dev.setup, hw.ep0, 8); dev.pos = 0; *c = 0;
        if (dev.setup[1] == 5) dev.new_addr = dev.setup[2];
        if (dev.setup[1] == 9) dev.config = dev.setup[2];
    } else if (v == 0x20u) {            /* IN data */
        const uint8_t *p = 0; uint32_t n = 0, want = dev.setup[6] | dev.setup[7] << 8;
        if (!dev_answers()) { *c = 0x10; return; }
        if (dev.setup[1] == 6 && dev.setup[3] == 1) p = DD, n = 18;
        if (dev.setup[1] == 6 && dev.setup[3] == 2) p = dev.cfg, n = dev.cfg_len;
        if (!p) { *c = 0x04; return; }
        if (n > want) n = want;
        n -= dev.pos; if (n > 64) n = 64;
        memcpy(hw.ep0, p + dev.pos, n); dev.pos += n;
        hw.ix[0][6] = (uint8_t)n; *c = 0x01;
    } else if (v == 0x60u) {            /* status IN */
        if (!dev_answers()) { *c = 0x10; return; }
        hw.ix[0][6] = 0; *c = 0x01;
        if (dev.new_addr) dev.addr = dev.new_addr, dev.new_addr = 0;
    } else if (v == 0x42u) {            /* status OUT */
        if (hw.ep0_n) FAIL("status OUT of %u bytes", hw.ep0_n);
        *c = dev_answers() ? 0 : 0x10;
    } else if (v == 0) *c = 0;
    else FAIL("CSR0 = %02x", v);
}
static void model_run(void)             /* the bulk endpoints, as time goes */
{
    uint8_t *t = &hw.ix[1][1], *r = &hw.ix[2][4];
    if (!hw.host) return;
    if ((*t & 1) && sim_ms - hw.tx_at >= (uint32_t)dev.nak_ms) {
        if (!dev_answers() || !dev.config) { *t = 0x04; return; }
        if ((hw.ix[1][8] & 0xF) != 2 || hw.ix[1][8] >> 4 != 2) FAIL("OUT to endpoint %02x", hw.ix[1][8]);
        if (hw.tx_n > 64 || dev.out_n + hw.tx_n > sizeof dev.out) FAIL("OUT of %u", hw.tx_n);
        memcpy(dev.out + dev.out_n, hw.tx, hw.tx_n); dev.out_n += hw.tx_n; dev.out_pkts++; *t = 0;
    }
    if ((*r & 0x21) == 0x20) {
        if (dev.stall_in) *r = 0x40;
        else if (dev_answers() && dev.in_n) {
            memcpy(hw.rx, dev.in, dev.in_n); hw.ix[2][6] = (uint8_t)dev.in_n; hw.ix[2][7] = 0; dev.in_n = 0; *r = 0x01;
        }
    }
}
static void sie_wr(uint32_t reg, uint32_t v)
{
    uint32_t ep = hw.reg[14];
    v &= 0xFF;
    if (!hw.host || !hw.powered) FAIL("SIE write %02x while not a running host", reg);
    if (reg >= 16) {
        if (reg == 0x11 && ep == 0) { model_ep0(v); return; }
        if (reg == 0x11 && (v & 1)) { if (hw.ix[ep][1] & 1) FAIL("TxPktRdy twice"); hw.tx_at = sim_ms; }
        if (reg == 0x14) { if (v & 0x10) { hw.ix[ep][4] = 0; hw.ix[ep][6] = 0; } else hw.ix[ep][4] = (uint8_t)v; return; }
        hw.ix[ep][reg - 16] = (uint8_t)(reg == 0x11 ? v & 1 : v);
        model_run();
        return;
    }
    if (reg == 1 && hw.reg[1] == 8 && v == 0) {     /* the end of a bus reset */
        dev.resets++; dev.addr = dev.config = 0; hw.frames = 0;
        if (dev.no_sof) dev.no_sof--, hw.frames = 0x80000000u;
    }
    hw.reg[reg] = (uint8_t)v;
}
static uint32_t sie_rd(uint32_t reg)
{
    uint32_t f = hw.frames & 0x80000000u ? 0 : sim_ms;
    if (!hw.host || !hw.powered) FAIL("SIE read %02x while not a running host", reg);
    if (reg >= 16) { model_run(); return hw.ix[hw.reg[14]][reg - 16]; }
    if (reg == 12) return f & 0xFF;
    if (reg == 13) return f >> 8 & 7;
    if (reg == 15) return dev.attached ? 0x5D : 0x19;
    return hw.reg[reg];
}
static void hw_ep0(void *p, uint32_t n) { hw.ep0 = p; hw.ep0_n = n; }
static void hw_tx(uint32_t ep, void *p, uint32_t n) { if (ep != 1) FAIL("tx ep"); hw.tx = p; hw.tx_n = n; }
static void hw_rx(uint32_t ep, void *p) { if (ep != 2) FAIL("rx ep"); hw.rx = p; }
static uint32_t hw_ms(void) { return sim_ms; }
static void hw_idle(void) { static int k; if (++k % 4 == 0) sim_ms++; }
static void uh_wait(uint32_t ms);
static void hw_probe_begin(void) { if (hw.host) FAIL("probe as a host"); hw.probe = 1; hw.pullup = 0; }
static void hw_probe_end(void) { hw.probe = 0; hw.pullup = 1; }
extern volatile uint8_t smcpad_usbhost_on;
static void hw_host_begin(void) { smcpad_usbhost_on = 1; hw.host = 1; hw.powered = 0; }
static void hw_host_reset(void) { hw.powered = 0; uh_wait(25); memset(hw.reg, 0, 32); memset(hw.ix, 0, sizeof hw.ix); hw.powered = 1; uh_wait(25); }
static void hw_host_end(void) { hw.host = hw.powered = 0; hw.probe = 0; hw.pullup = 1; smcpad_usbhost_on = 0; dev_inits++; }
static int sim_no_suspend, sim_dead_frames; static uint32_t sim_usbd;
static uint32_t hw_usbd(void)
{
    if (sim_computer) sim_usbd = 5;
    else if (sim_usbd && !sim_no_suspend) sim_usbd |= 2;
    return sim_usbd;
}
static void hw_forget_computer(void) { if (sim_computer) FAIL("a computer in use forgotten"); sim_usbd = 0; }
static uint32_t hw_frame(void) { static uint32_t f; if (sim_computer && !sim_dead_frames) f = sim_ms & 0x7FF; return f; }
static uint32_t hw_bus_resets(void) { return sim_resets; }
