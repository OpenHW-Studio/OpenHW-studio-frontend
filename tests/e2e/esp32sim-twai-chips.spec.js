import { test, expect } from '@playwright/test';

// TWAI (CAN) virtual-peer cells for the esp32sim chips whose TWAI rows are
// still ⏳ in FEATURES.md: C5, P4, H2 (+ S31 attempt/skip-with-reason).
//
// Mirrored existing cell (no new harness invented): the green classic/S3/
// C3/C6 recipe in esp32-virt-twai-pcnt.spec.js (itself "the same recipe as
// the green classic cells esp32-twai.spec.js RX + esp32-twai-tx.spec.js TX"):
//   runner board attr canPeer:1 (esp32sc-runner.ts startCan/pumpCan, no
//   gateway socket) injects one standard frame/s (id 0x123, DE AD BE EF)
//   via esp32sim_can_receive and surfaces guest TX on the serial tap as
//   HOST_TWAI_TX:id=…,dlc=…,b0=…. Guest sketch below is the virt spec's
//   combined RX+TX sketch verbatim (install+start, transmit id 0x123
//   DEADBEEF once, then listen for the peer's 1/s injected 0x123 frame);
//   per-chip pins only configure the guest driver (engine TWAI is reached
//   through the runner can peer), exactly as the virt spec does for
//   S3/C3/C6 (4/5).
//
// Host truth asserted (never guest self-report alone): guest
// TWAI_RX:id=291,dlc=4,b0=222 (the peer-injected frame, b0=0xDE=222) AND
// the runner-drained HOST_TWAI_TX:id=291 line (engine truth, ie. the guest
// frame actually left the modelled controller).
//
// Pinned-wasm feature probe: the engine host-CAN dispatch
// (esp32sim wasm/src/can.rs ctrl_mut / esp32sim_can_take) is per-chip —
// at the engine source behind this pin it has branches for P4 (ctrl 0-2)
// and H2 (ctrl 0) but NO C5 branch and NO S31 branch (S31 TWAI is the
// CAN-FD TwaiFd model in esp32s31 periph, not mounted in the wasm can
// dispatch). On a fresh machine esp32sim_can_receive(ctrl 0) returns
// rc=1 when the chip has no controller in that dispatch, rc=3 when a
// controller exists but is still in reset (pre-install), rc=0 if taken.
// Each runtime cell below probes the SERVED pinned wasm first
// (construct via the bridge factory, plain esp32sim_new fallback, the
// same pattern as the construct cells in esp32sim-chips.spec.js) and
// test.skips with the verbatim rc when rc===1. The probe also offers
// an FD-flagged frame (flags=4): rc2 on a classic controller, rc!=2
// only where a TwaiFd controller is mounted (c5 gate below) — a guest-only TWAI
// self-report (TWAI_TX_OK with no drained HOST_TWAI_TX and no peer RX)
// is never claimed as a pass. Served-wasm sha256 is asserted against
// PINNED_WASM_SHA256 (the const in esp32sim-chips.spec.js, truth here).
//
// Per-chip guest-path facts (sourced, not assumed):
//   c5: BOARD_FQBN.esp32c5 exists (simulatorConstants.js,
//       esp32:esp32:esp32c5, arduino-esp32 core 3.3.10); bridge factory
//       constructs esp32c5 @240 MHz (chips spec C5 construct cell).
//   p4: BOARD_FQBN.esp32p4 = esp32p4:FlashSize=2M,PartitionScheme=minimal
//       (core 3.3.10); bridge/plain construct @360 MHz (chips spec P4
//       construct cell, flashMb=2).
//   h2: BOARD_FQBN.esp32h2 exists (esp32:esp32:esp32h2, core 3.3.10
//       boards.txt:586); bridge constructs esp32h2 @96 MHz (chips spec
//       H2 construct cell).
//   s31: NO guest path (three stacked blockers, see the s31 runtime cell
//       below): no BOARD_FQBN.esp32s31 entry — intentionally absent in
//       simulatorConstants.js ("arduino-esp32 core 3.3.10 has no
//       esp32s31 board (backend compile unavailable)"), boards-registry
//       esp32s31 firmware is FIXEDBIN-only, and public/firmware has no
//       TWAI/CAN esp32s31 image (esp32s31-*-fixture.bin set is camcap/
//       cam/crypto-etm/dac/espnow/gpio/hello/i2c/lcd/ledc/psram/sdmmc/
//       sdspi/secread/sleep/thread/timers/touch/usbhost/wifi — none
//       drives TWAI). The mirrored legacy driver/twai.h sketch cannot
//       be backend-compiled for S31, and S31 silicon TWAI is CAN FD
//       (TwaiFd, IDF v6.1) — a different guest driver API — so the S31
//       runtime cell is test.skip with that reason; the s31 probe cell
//       records the pinned-wasm feature truth (construct + can rc).
//
// Env filter: TWAI_ONLY=c5,p4,h2,s31,s31-probe (cell keys / probe ids).
//
// Browser run 2026-12-15 (pin 1b3a5525…, preview :5461, serial):
//   PASS probe c5/p4/h2/s31 (shaOk, bridge construct @240/360/96/320 MHz;
//        can_receive ctrl0/1 rc c5=[1,1] p4=[3,3] h2=[3,1] s31=[1,1])
//   PASS p4 + h2 runtime (TWAI_DRV_OK/TWAI_START_OK/TWAI_TX_OK:291 +
//        HOST_TWAI_TX:id=291,dlc=4,b0=222 + TWAI_RX:id=291,dlc=4,b0=222)
//   SKIP c5 runtime with rc=1 reason (no C5 branch in the pinned wasm
//        host CAN dispatch; engine gap, guest self-report not claimed)
//   SKIP s31 runtime (no guest path, see cell; probe rc=[1,1])
//   6 passed, 2 skipped (4.9m)
//
// Rerun 2026-12-15 (pin 80f01864…, TWAI_ONLY=c5, preview :5527):
//   PASS probe c5 (shaOk, bridge @240 MHz, canReceiveRc=[3,3] — C5
//        dispatch present, engine fix 7793c81e in pin; was [1,1] rc1)
//   FAIL c5 runtime x3 deterministic, then re-skipped verbatim (see
//        TWAI_CHIPS c5 blocked): TWAI_RUN pass:false, serial:"" — no
//        TWAI_RX:id=291 guest line, no HOST_TWAI_TX host line.
//
// Diag 2026-12-15 (pin 3887ce52…, preview :5541, served sha verified
// 3887ce52…; circuit byte-identical to p4/h2 — same setupCircuit call,
// attrs {canPeer:1}, pins 4/5, run window/needle; only chip.type/board
// differ): root cause is NOT wiring/serial-capture/runner gating
// (startCan/pumpCan are chip-generic, no canPins gate in CHIP_CONFIG).
//   1. Legacy driver/twai.h sketch cannot link for esp32c5: backend
//      job failed httpStatus400 linker-error "undefined reference to
//      twai_driver_install/twai_start/twai_transmit/twai_receive"
//      (browser console: [BackendCompile] Failed in 9741ms) → no
//      firmware → TWAI_RUN serial:"" exactly as above. Same sketch
//      compiles HTTP200 for p4/h2/c6 (direct backend curl + nm:
//      esp32c5-libs libdriver.a defines no legacy twai_* symbols;
//      c5 TWAI is CAN-FD-only, new node API in libesp_driver_twai.a).
//   2. New-API sketch (esp_twai_onchip twai_new_node_onchip) compiles
//      + boots on c5 and serial reaches TWAI_TX_READY/TWAI_DRV_OK,
//      then hangs in twai_node_enable (never TWAI_START_OK): engine
//      esp32c5 mounts classic Twai at 0x6000B000/D000, not TwaiFd
//      (FD MODE_SETTINGS ENA bit22 @+0x04 / INT_STAT @+0x10 land on
//      classic CMR/IER). Engine fix = mount esp_periph::TwaiFd on C5
//      + wasm can.rs C5 dispatch branch; then unskip with the
//      node-API sketch. See the c5 runtime BLOCKED-pin gate below.
//
// Node-API prep 2026-12-15 (FE md 248b9b3f, pin e31297db… = repin-17
// from engine 270f7935): engine fix LANDED in engine md as 17a74327
// (esp32c5 mounts TwaiFd behind PCR gates; wasm can.rs Classic/Fd
// dispatch enum, FD refused rc2 on classic controllers, accepted on
// C5). No repin-18 pin (source >= 17a74327) exists in FE yet, so the
// c5 runtime cell below is switched to the node-API guest sketch but
// GATED live by feature truth, not by hope: probeCan also offers an
// FD-flagged frame (flags=4) per ctrl 0/1 — rc2 = classic mount (FD
// refused), rc!=2 (3 pre-install / 0 taken) = TwaiFd mounted. The
// cell test.skips BLOCKED-pin while the served pin is a known
// pre-TwaiFd pin (PRE_TWAIFD_PINS) or the FD probe still says
// rc 1/2/no-export; it goes live automatically on the repin-18 pin
// (main lane mirrors it + flips FEATURES on PASS). Node-API sketch
// compile for esp32c5 is proven (diag job 90d36c28 Done 4681ms).
//
// LIVE PASS 2026-12-15 (pin 34d06c9c… = repin-18 from engine
// 17a74327, FE md 2b981ead, preview :5544 served sha verified
// 34d06c9c…, TWAI_ONLY=c5 serial --workers=1): probe PASS
// TWAI_PROBE c5 {"shaOk":true,"via":"bridge","cpuHz":240000000,
// "canReceiveRc":[3,3],"canReceiveFdRc":[3,3],"canTake":0} (FD rc3
// not rc2 — TwaiFd mounted, gate opened) + runtime PASS TWAI_RUN c5
// {"ok":true,"pass":true,"reasons":[],"lines":["TWAI_TX_READY",
// "TWAI_DRV_OK","TWAI_START_OK","TWAI_TX_OK:291",
// "HOST_TWAI_TX:id=291,dlc=4,b0=222","TWAI_RX:id=291,dlc=4,b0=222", …]}
// (peer RX repeats 1/s). 2 passed, 6 skipped (2.7m). FEATURES flip
// is the main lane's.

const ONLY = (process.env.TWAI_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const wanted = (id) => !ONLY.length || ONLY.includes(id);

// Truth: PINNED_WASM_SHA256 in esp32sim-chips.spec.js (line 18).
const PINNED_WASM_SHA256 = '5bf4cf9576ceaf65f9e9583266d1faed510b22f6e9a99eaa209387e4ba6b7b50';

// Served pins whose esp32c5 TWAI mount is the CLASSIC model (repin-15
// 3887ce52…, repin-17 e31297db… from engine 270f7935 — both predate the
// TwaiFd mount 17a74327). The c5 node-API runtime cell skips
// BLOCKED-pin on these (and on FD-probe rc 1/2); a repin-18 pin
// (source >= 17a74327) is neither listed nor rc2, so the cell goes
// live there without a spec edit beyond the pin-const mirror.
const PRE_TWAIFD_PINS = [
  '3887ce52735bbfdabfdd1f55c6dbfc4163e414d17baf9c8455812a1e05f6a877',
  'e31297db27a7bbc038c430bcd9fd3b4502c5dcb7b561eb842a6c180c6c667888',
];

const TWAI_CHIPS = [
  // c5: node-API guest (esp_twai_onchip) — legacy driver/twai.h cannot
  // link for esp32c5 (see header diag). LIVE PASS on repin-18+
  // (34d06c9c…, 2026-12-15); the runtime cell still gates on the
  // FD-flag probe + PRE_TWAIFD_PINS, skipping BLOCKED-pin on any
  // pre-TwaiFd pin. Probe cell always live; FEATURES flip is main lane's.
  { key: 'c5', type: 'openhw-esp32c5', board: 'esp32c5', flashMb: 4, cpuHz: 240000000, tx: 4, rx: 5, api: 'node' },
  { key: 'p4', type: 'openhw-esp32p4', board: 'esp32p4', flashMb: 2, cpuHz: 360000000, tx: 4, rx: 5 },
  { key: 'h2', type: 'openhw-esp32h2', board: 'esp32h2', flashMb: 4, cpuHz: 96000000, tx: 4, rx: 5 },
  { key: 's31', type: 'openhw-esp32s31', board: 'esp32s31', flashMb: 2, cpuHz: 320000000, tx: 4, rx: 5 },
];

// Combined RX+TX sketch — verbatim from esp32-virt-twai-pcnt.spec.js
// twaiTxCode (lines 32-36), per-chip tx/rx pins substituted.
const twaiTxCode = (tx, rx) => [
  '#include "driver/twai.h"',
  `void setup(){Serial.begin(115200);Serial.println("TWAI_TX_READY");twai_general_config_t g=TWAI_GENERAL_CONFIG_DEFAULT((gpio_num_t)${tx},(gpio_num_t)${rx},TWAI_MODE_NORMAL);twai_timing_config_t t=TWAI_TIMING_CONFIG_500KBITS();twai_filter_config_t f=TWAI_FILTER_CONFIG_ACCEPT_ALL();if(twai_driver_install(&g,&t,&f)==ESP_OK){Serial.println("TWAI_DRV_OK");}else{Serial.println("TWAI_DRV_FAIL");return;}if(twai_start()==ESP_OK){Serial.println("TWAI_START_OK");}else{Serial.println("TWAI_START_FAIL");return;}twai_message_t txm;txm.identifier=0x123;txm.extd=0;txm.rtr=0;txm.data_length_code=4;txm.data[0]=0xDE;txm.data[1]=0xAD;txm.data[2]=0xBE;txm.data[3]=0xEF;for(int i=0;i<20;i++){if(twai_transmit(&txm,pdMS_TO_TICKS(200))==ESP_OK){Serial.println("TWAI_TX_OK:291");break;}Serial.println("TWAI_TX_RETRY");delay(500);}}`,
  'void loop(){twai_message_t m;if(twai_receive(&m,pdMS_TO_TICKS(100))==ESP_OK){Serial.print("TWAI_RX:id=");Serial.print(m.identifier);Serial.print(",dlc=");Serial.print(m.data_length_code);Serial.print(",b0=");Serial.println(m.data[0]);}delay(200);}',
].join('\n');

// C5 node-API sketch (esp_driver_twai, IDF5.5 esp_twai_onchip.h) — the
// diag sketch that backend-compiled for esp32c5 (Done 4681ms) and
// reached TWAI_DRV_OK on pin 3887ce52 (then hung in twai_node_enable
// on the classic mount; TwaiFd mount 17a74327 completes the FCSI
// poll). Same guest-visible tokens as twaiTxCode so runTwai asserts
// one needle set for every chip: TWAI_TX_READY / TWAI_DRV_OK /
// TWAI_START_OK / TWAI_TX_OK:291 / TWAI_RX:id=291,dlc=4,b0=222.
// RX arrives via the on_rx_done ISR callback (twai_node_receive_from_isr
// into a latch the loop prints) — there is no blocking receive API.
const twaiNodeCode = (tx, rx) => [
  '#include "esp_twai_onchip.h"',
  '#include "esp_twai.h"',
  'static twai_node_handle_t node=nullptr;',
  'static volatile bool rxPending=false;',
  'static uint32_t rxId=0;static uint16_t rxDlc=0;static uint8_t rxB0=0;',
  'static bool onRxDone(twai_node_handle_t h,const twai_rx_done_event_data_t*e,void*ctx){twai_frame_t f;uint8_t buf[64];f.header={};f.buffer=buf;f.buffer_len=sizeof(buf);if(twai_node_receive_from_isr(h,&f)==ESP_OK){rxId=f.header.id;rxDlc=f.header.dlc;rxB0=f.buffer_len>0?buf[0]:0;rxPending=true;}return false;}',
  'void setup(){Serial.begin(115200);Serial.println("TWAI_TX_READY");twai_onchip_node_config_t cfg={};',
  `cfg.io_cfg.tx=(gpio_num_t)${tx};cfg.io_cfg.rx=(gpio_num_t)${rx};cfg.io_cfg.quanta_clk_out=(gpio_num_t)-1;cfg.io_cfg.bus_off_indicator=(gpio_num_t)-1;`,
  'cfg.bit_timing.bitrate=500000;cfg.bit_timing.sp_permill=750;cfg.fail_retry_cnt=-1;cfg.tx_queue_depth=5;cfg.intr_priority=0;',
  'if(twai_new_node_onchip(&cfg,&node)!=ESP_OK){Serial.println("TWAI_NODE_FAIL");return;}Serial.println("TWAI_DRV_OK");twai_event_callbacks_t cbs={};cbs.on_rx_done=onRxDone;twai_node_register_event_callbacks(node,&cbs,nullptr);',
  'if(twai_node_enable(node)!=ESP_OK){Serial.println("TWAI_START_FAIL");return;}Serial.println("TWAI_START_OK");',
  'uint8_t data[4]={0xDE,0xAD,0xBE,0xEF};twai_frame_t txm={};txm.header.id=0x123;txm.header.dlc=4;txm.buffer=data;txm.buffer_len=4;',
  'for(int i=0;i<20;i++){if(twai_node_transmit(node,&txm,200)==ESP_OK){Serial.println("TWAI_TX_OK:291");break;}Serial.println("TWAI_TX_RETRY");delay(500);}}',
  'void loop(){if(rxPending){rxPending=false;Serial.print("TWAI_RX:id=");Serial.print(rxId);Serial.print(",dlc=");Serial.print(rxDlc);Serial.print(",b0=");Serial.println(rxB0);}delay(200);}',
].join('\n');

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('TWAI_PAGEERROR:', String(e.message || e).slice(0, 300)));
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

// Pinned-wasm host-CAN feature probe (construct pattern from the
// esp32sim-chips.spec.js construct cells): fetch the served bridge wasm,
// assert its sha256 is the pin, construct this chip (bridge factory,
// plain fallback), then offer one standard frame (id 0x123, DEADBEEF)
// per controller 0/1 via esp32sim_can_receive and drain with
// esp32sim_can_take. rc: 0=taken, 1=no such controller in the host CAN
// dispatch, 2=bad args, 3=controller in reset/filtered/full (expected
// pre-install on a fresh machine that HAS a controller).
async function probeCan(page, chip) {
  const r = await page.evaluate(async ({ sha, board, flashMb }) => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const mem = () => new Uint8Array(w.memory.buffer);
    const withText = (s, f) => {
      const buf = new TextEncoder().encode(s);
      const p = w.esp32sim_alloc(buf.length);
      try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    const out = { shaOk: digest === sha, via: null, emu: null, cpuHz: 0, canReceiveRc: null, canReceiveFdRc: null, canTake: null };
    let emu = Number(withText(board, (p, n) => w.esp32sim_new_bridge(p, n, flashMb, 0))) || 0;
    if (emu) out.via = 'bridge';
    else {
      emu = Number(withText(board, (p, n) => w.esp32sim_new(p, n, flashMb, 0))) || 0;
      if (emu) out.via = 'plain';
    }
    if (!emu) return out;
    out.emu = emu;
    out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
    if (typeof w.esp32sim_can_receive !== 'function' || typeof w.esp32sim_can_take !== 'function') {
      out.canReceiveRc = ['no-export', 'no-export'];
      out.canReceiveFdRc = ['no-export', 'no-export'];
    } else {
      const q = w.esp32sim_alloc(4);
      try {
        mem().set([0xde, 0xad, 0xbe, 0xef], q);
        out.canReceiveRc = [0, 1].map((ctrl) => Number(w.esp32sim_can_receive(emu, ctrl, q, 4, 0x123, 0)));
        // FD-flagged offer (flags=4=FLAG_FD, engine wasm can.rs): rc2 =
        // classic controller (FD refused), rc1 = no controller, rc3 =
        // FD controller present but disabled/in reset pre-install,
        // rc0 = taken. This is the TwaiFd-mount discriminator for c5
        // (mount landed engine 17a74327; repin-18 carries it to FE).
        out.canReceiveFdRc = [0, 1].map((ctrl) => Number(w.esp32sim_can_receive(emu, ctrl, q, 4, 0x123, 4)));
      } finally { w.esp32sim_free(q, 4); }
      out.canTake = Number(w.esp32sim_can_take(emu)) || 0;
    }
    if (typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
    return out;
  }, { sha: PINNED_WASM_SHA256, board: chip.board, flashMb: chip.flashMb });
  console.log('TWAI_PROBE', chip.key, JSON.stringify(r));
  return r;
}

async function runTwai(page, chip) {
  const setup = await page.evaluate(({ t, a, c }) => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'esp1', type: t, attrs: a, x: 100, y: 100 }],
    wires: [],
    code: c,
  }), { t: chip.type, a: { canPeer: 1 }, c: chip.api === 'node' ? twaiNodeCode(chip.tx, chip.rx) : twaiTxCode(chip.tx, chip.rx) });
  expect(setup.ok).toBe(true);
  // Run window must cover both the TX setup burst and a peer injection
  // (peer injects 0x123 DEADBEEF once per second once armed) — virt spec.
  const verdict = await page.evaluate(() => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: 'TWAI_RX:id=291', telemetryMode: 'detail',
  }));
  const serial = String(verdict.serial || '');
  const twaiLines = serial.split('\n').filter((l) => /TWAI|HOST_TWAI/.test(l)).slice(0, 20);
  console.log('TWAI_RUN', chip.key, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    lines: twaiLines, serial: serial.slice(0, 600),
  }).slice(0, 1800));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  expect(serial).toContain('TWAI_START_OK');
  expect(serial).toContain('TWAI_TX_OK:291');
  // Host truth (TX): the runner drained the guest frame off the modelled
  // controller and surfaced it on the serial tap.
  const m = /HOST_TWAI_TX:id=(\d+)/.exec(serial);
  expect(m).toBeTruthy();
  expect(Number(m[1])).toBe(291);
  // Host truth (RX): the peer-injected standard frame (0x123 DEADBEEF)
  // received by the guest IDF twai driver (b0=0xDE=222).
  expect(serial).toContain('TWAI_RX:id=291,dlc=4,b0=222');
  await page.evaluate(() => window.OpenHWE2E.stop());
}

test.describe('esp32sim TWAI chips via canPeer virtual peer (C5/P4/H2 live when pinned-wasm dispatch supports the chip; S31 skipped with reason)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of TWAI_CHIPS) {
    test(`probe ${chip.key}: pinned wasm constructs ${chip.board} + host CAN dispatch rc (feature truth, not TWAI proof)`, async ({ page }) => {
      test.skip(!wanted(chip.key) && !wanted(`${chip.key}-probe`), 'TWAI_ONLY filter');
      const r = await probeCan(page, chip);
      expect(r.shaOk).toBe(true);
      expect(r.emu).toBeTruthy();
      expect(r.cpuHz).toBe(chip.cpuHz);
      expect(Array.isArray(r.canReceiveRc)).toBe(true);
      expect(Array.isArray(r.canReceiveFdRc)).toBe(true);
    });
  }

  for (const chip of TWAI_CHIPS.filter((c) => c.key !== 's31')) {
    test(`TWAI ${chip.key}: guest TX+RX vs canPeer virtual peer on ${chip.type}`, async ({ page }) => {
      test.skip(!wanted(chip.key), 'TWAI_ONLY filter');
      const probe = await probeCan(page, chip);
      expect(probe.shaOk).toBe(true);
      expect(probe.emu).toBeTruthy();
      if (chip.api === 'node') {
        // Live only on a TwaiFd-mounted pin (engine 17a74327 = repin-18+):
        // the node-API guest hangs in twai_node_enable on the classic
        // mount (diag verbatim in header). Gate on served truth — FD
        // probe rc (2=classic/FD-refused, 1=no controller) and the
        // known pre-TwaiFd pin shas — never on the pin being new.
        const fd0 = probe.canReceiveFdRc?.[0];
        if (PRE_TWAIFD_PINS.includes(PINNED_WASM_SHA256) || fd0 === 1 || fd0 === 2 || fd0 === 'no-export') {
          test.skip(true, `BLOCKED-pin ${PINNED_WASM_SHA256.slice(0, 8)}: c5 node-API runtime needs the TwaiFd mount (engine 17a74327, repin-18+) — runtime probe TWAI_PROBE c5 ${JSON.stringify({ shaOk: probe.shaOk, via: probe.via, cpuHz: probe.cpuHz, canReceiveRc: probe.canReceiveRc, canReceiveFdRc: probe.canReceiveFdRc, canTake: probe.canTake })}: FD offer rc=${JSON.stringify(fd0)} (2=classic mount refuses FD, 1=no controller) and pin in PRE_TWAIFD_PINS=${PRE_TWAIFD_PINS.includes(PINNED_WASM_SHA256)} (3887ce52=rep15-classic, e31297db=rep17-classic, both predate 17a74327). On the classic mount the node-API guest compiles+boots to TWAI_TX_READY/TWAI_DRV_OK then hangs in twai_node_enable (diag pin 3887ce52, serial never TWAI_START_OK) and the legacy driver/twai.h sketch cannot link for esp32c5 at all (linker undefined twai_driver_install/twai_start/twai_transmit/twai_receive). Goes live automatically when the served pin mounts TwaiFd (FD rc!=2); guest self-report alone is never claimed.`);
          return;
        }
      }
      if (probe.canReceiveRc?.[0] === 1 || probe.canReceiveRc?.[0] === 'no-export') {
        test.skip(true, `pinned wasm (${PINNED_WASM_SHA256.slice(0, 8)}…) host CAN dispatch has no ${chip.board} controller: esp32sim_can_receive ctrl0 rc=${JSON.stringify(probe.canReceiveRc)} via=${probe.via} (engine wasm/src/can.rs ctrl_mut/esp32sim_can_take branch missing for this chip on this pin; guest TWAI self-report alone is not claimed — revisit when the pin's can dispatch mounts this chip's TWAI)`);
        return;
      }
      await runTwai(page, chip);
    });
  }

  test.skip('TWAI s31: guest TX+RX vs canPeer virtual peer on openhw-esp32s31 (no guest path exists)', async () => {
    // No esp32s31 board in arduino-esp32 core 3.3.10 and intentionally
    // NO BOARD_FQBN.esp32s31 entry (src/pages/simulationpage/constants/
    // simulatorConstants.js: "esp32s31: intentionally NO BOARD_FQBN
    // entry — arduino-esp32 core 3.3.10 has no esp32s31 board (backend
    // compile unavailable). Boot is FIXEDBIN merged flash only"), and
    // boards-registry esp32s31 firmware:['fixed-bin'] agrees. The
    // committed FIXEDBIN set in public/firmware (esp32s31-*-fixture.bin:
    // camcap/cam/crypto-etm/dac/espnow/gpio/hello/i2c/lcd/ledc/psram/
    // sdmmc/sdspi/secread/sleep/thread/timers/touch/usbhost/wifi) has
    // no TWAI/CAN image, so the mirrored legacy driver/twai.h guest
    // sketch has no firmware to run as. S31 silicon TWAI is CAN FD
    // (esp32s31 periph TwaiFd, IDF v6.1 bases) — a different guest
    // driver API than the mirrored legacy sketch — and the pinned
    // wasm host CAN dispatch has no S31 branch either (s31 probe cell
    // records the verbatim construct/can rc). Authoring an S31 TWAI
    // cell needs an IDF v6.1 FIXEDBIN TWAI-FD build slot plus a
    // dispatch branch; do not fabricate a flash image from another chip.
  });
});
