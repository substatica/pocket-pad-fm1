/* cc -DUH_TEST -Ifw/usb -Itests tests/usb_host_test.c: the host driver against the model in uh_test_hw.h */
#include "../fw/usb/usb_host_br25.c"

/* an FM-1-like composite: audio control, then padding interfaces, the MIDI streaming one last (OUT 2, IN 2) */
static uint8_t cfg[900]; static uint32_t cfg_n;
static void add(const uint8_t *p, uint32_t n) { memcpy(cfg + cfg_n, p, n); cfg_n += n; }
static void mk_cfg(uint32_t pad, int midi)
{
    static const uint8_t C[9] = {9, 2, 0, 0, 3, 1, 0, 0x80, 50}, AC[9] = {9, 4, 0, 0, 0, 1, 1, 0, 0},
        V[9] = {9, 4, 1, 0, 1, 0xFF, 0, 0, 0}, VE[7] = {7, 5, 0x03, 2, 64, 0, 0}, X[10] = {10, 0x24},
        MS[9] = {9, 4, 2, 0, 2, 1, 3, 0, 0}, EO[9] = {9, 5, 0x02, 2, 64, 0, 0, 0, 0}, EI[9] = {9, 5, 0x82, 2, 64, 0, 0, 0, 0};
    cfg_n = 0; add(C, 9); add(AC, 9); add(V, 9); add(VE, 7);
    while (cfg_n < pad) add(X, 10);
    if (midi) { add(MS, 9); add(EO, 9); add(EI, 9); }
    cfg[2] = (uint8_t)cfg_n; cfg[3] = (uint8_t)(cfg_n >> 8);
    dev.cfg = cfg; dev.cfg_len = cfg_n;
}
static void run(uint32_t ms) { uint32_t t = sim_ms; while (sim_ms - t < ms) { smcpad_usbhost_task(); hw_idle(); } }
static void boot(void)
{
    memset(&uh, 0, sizeof uh); memset(&dev, 0, sizeof dev); memset(&hw, 0, sizeof hw);
    smcpad_usbhost_on = 0; hw.pullup = 1; sim_computer = 0; sim_resets = 0; log_n = 0; sim_usbd = 0; sim_no_suspend = sim_dead_frames = 0; dev_inits = 0;
    mk_cfg(40, 1); smcpad_usbhost_enable(1);
}
static void show_log(void)
{
    smcpad_usbhost_log_t e;

    for (uint32_t i = 0; smcpad_usbhost_log(i, &e); i++) {
        printf("  %u %c %d %x %x\n", e.ms, e.op, e.r, e.a, e.b);
    }
}
#define CHECK(x) do { if (!(x)) { show_log(); FAIL("%s", #x); } } while (0)

int main(void)
{
    uint8_t p[4] = {9, 0x90, 36, 100}, q[4];
    uint32_t i;

    boot(); run(10000); CHECK(uh.state == SMCPAD_USBHOST_DEVICE && hw.pullup); puts("ok nothing attached: a device");
    boot(); dev.computer = 1; run(10000); CHECK(!dev.resets && !smcpad_usbhost_on && hw.pullup);
    puts("ok a computer that has not looked yet: never its host");
    boot(); dev.computer = 1; sim_computer = 1; run(1000);
    for (i = 0; i < 20000; i++) { run(1); if (hw.probe) CHECK(!"probed under a computer"); }
    puts("ok a computer using the port: the pull-up is never let go");
    boot(); sim_dead_frames = 1; dev.computer = sim_computer = 1;
    for (i = 0; i < 9000; i++) { run(1); if (hw.probe) CHECK(!"probed under a computer whose frames do not count"); }
    puts("ok its frames cannot be read: TinyUSB's word instead");
    boot(); sim_no_suspend = 1; dev.computer = sim_computer = 1; run(3000); dev.computer = sim_computer = 0; run(3000);
    CHECK(!sim_usbd && !smcpad_usbhost_on); dev.attached = 1; run(5000); CHECK(uh.state == SMCPAD_USBHOST_CONNECTED);
    dev.attached = 0; run(50); dev.computer = sim_computer = 1; dev.resets = 0; run(20000); CHECK(!dev.resets && !smcpad_usbhost_on);
    puts("ok computer unplugged without a suspend, then an FM-1, then the computer again");
    boot(); for (i = 0; i < 100; i++) { sim_resets++; run(100); if (hw.probe) CHECK(!"probed while enumerating"); }
    puts("ok a computer enumerating slowly: left alone");
    boot(); smcpad_usbhost_enable(0); dev.attached = 1; run(10000); CHECK(!smcpad_usbhost_on); puts("ok not enabled: a device");

    boot(); dev.attached = 1; run(4000);
    CHECK(smcpad_usbhost_state() == SMCPAD_USBHOST_CONNECTED && dev.config == 1 && dev.addr == 1);
    CHECK(smcpad_usbhost_device() == 0x43534631u);
    CHECK(smcpad_usbhost_write(p)); run(3); CHECK(dev.out_n == 4 && !memcmp(dev.out, p, 4)); puts("ok found, a note sent");
    dev.nak_ms = 3;
    for (i = 0; i < 300; i++) { p[2] = (uint8_t)(i & 127); p[3] = (uint8_t)(i >> 7); while (!smcpad_usbhost_write(p)) run(1); }
    run(200); CHECK(dev.out_n == 4 + 1200);
    for (i = 0; i < 300; i++) CHECK(dev.out[4 + 4 * i + 2] == (i & 127) && dev.out[4 + 4 * i + 3] == i >> 7);
    CHECK(dev.out_pkts < 150); puts("ok 300 events to a slow device: in order, none lost or twice, batched");
    static const uint8_t IN[12] = {9, 0x90, 60, 1, 0, 0, 0, 0, 8, 0x80, 60, 0};
    dev.in = IN; dev.in_n = 12; run(5);
    CHECK(smcpad_usbhost_read(q) && q[1] == 0x90 && smcpad_usbhost_read(q) && q[1] == 0x80 && !smcpad_usbhost_read(q));
    puts("ok its own MIDI read, padding left out");
    dev.attached = 0; run(30); CHECK(!smcpad_usbhost_on && hw.pullup && dev_inits == 1 && !smcpad_usbhost_write(p));
    dev.attached = 1; dev.addr = dev.config = 0; dev.out_n = 0; run(4000);
    CHECK(smcpad_usbhost_write(p)); run(5); CHECK(dev.out_n == 4); puts("ok unplugged: a device again; plugged in again: found");

    boot(); mk_cfg(600, 1); dev.attached = 1; run(4000); CHECK(uh.state == SMCPAD_USBHOST_CONNECTED);
    puts("ok MIDI last in a 620-byte configuration");
    boot(); mk_cfg(94, 1); add((const uint8_t[7]){7, 0x24}, 7); cfg[2] = 128; dev.cfg_len = cfg_n; CHECK(cfg_n == 128);
    dev.attached = 1; run(4000); CHECK(uh.state == SMCPAD_USBHOST_CONNECTED); puts("ok a configuration of whole packets");
    boot(); dev.no_sof = 1; dev.attached = 1; run(4000); CHECK(uh.state == SMCPAD_USBHOST_CONNECTED && dev.resets == 2);
    puts("ok no frames after the first reset: reset again");
    boot(); dev.stall_in = 1; dev.attached = 1; run(4000); CHECK(smcpad_usbhost_write(p)); run(5); CHECK(dev.out_n == 4);
    puts("ok its IN endpoint stalls: OUT goes on");
    boot(); mk_cfg(40, 0); dev.attached = 1; run(20000); CHECK(uh.state == SMCPAD_USBHOST_NO_MIDI && dev.resets == 1);
    dev.attached = 0; run(50); CHECK(!smcpad_usbhost_on); puts("ok no MIDI: left alone until unplugged");
    boot(); dev.silent = 1; dev.attached = 1; run(20000); CHECK(uh.state == SMCPAD_USBHOST_FAILED && dev.resets > 9);
    dev.silent = 0; run(9000); CHECK(uh.state == SMCPAD_USBHOST_CONNECTED); puts("ok silent at first: tried again and found");
    dev.silent = 1; CHECK(smcpad_usbhost_write(p)); run(100); CHECK(uh.state != SMCPAD_USBHOST_CONNECTED);
    dev.attached = 0; run(9000); CHECK(!smcpad_usbhost_on); puts("ok gone quiet, then unplugged: a device again");
    puts("all passed");
    return 0;
}
