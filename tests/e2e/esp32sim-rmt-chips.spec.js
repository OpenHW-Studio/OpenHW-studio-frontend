import { test, expect } from '@playwright/test';

// RMT TX/RX remainder cells for the esp32sim chip boards beyond the
// proven paths (esp32-virt-rmt.spec.js: TX NeoPixel replay on
// S3/C3/C6/CAM; RX IDF5 guest receive on ESP32/S3/C3/C6/CAM).
// This spec extends those exact guest sketches + virtual-peer/RX
// stimulus harness to C5/P4/H2, and records S31 truth (model present,
// no guest compile path). Structure mirrors esp32sim-i2s-chips.spec.js.
//
// Mirrored-pattern audit (esp32-virt-rmt.spec.js, md 64f5a8fe):
//   TX: Adafruit_NeoPixel ring(3)+mat(3) sketch -> NEO_DONE; engine
//       captures decoded WS2812 bits (bridge_rmt_take), runner replays
//       onto DIN; assert ring+mat activePixels == 3 (host truth).
//   RX: guest IDF5 rmt_rx channel on the IR receiver OUT pin; host
//       ir-receiver emits POWER NEC burst (ir-send event afterMs 8000);
//       guest on_recv_done prints RMT_SYMS:<n> firstLo/firstHi; assert
//       n > 10 and receiver lastButton == POWER. Loop re-arm discipline
//       (no delay(50), no rmt_receive while RUNNING, no static in loop)
//       copied verbatim from the proven spec.
//
// Runner audit (esp32sc-runner.ts, md 64f5a8fe; no runner change made):
//   TX drain (3539-3594): esp32sim_bridge_rmt_take drained
//       unconditionally per tick when the export exists; decoded bits
//       replay per-pin gated on neoGpios (buildNeoMap 3228-3250, built
//       from DIN wiring only), plus HOST_RMT_TX serial tap. No board
//       gate anywhere in the drain — chip-generic by construction.
//   RX: no runner code — the guest RMT peripheral itself decodes pin
//       levels the ir-receiver model drives through the wire net.
//
// Engine audit (esp32sim md a871d6f8, bridge pin 1b3a5525 source
// 094cc4c5; wasm/src/host_bridge.rs:1942 esp32sim_bridge_rmt_take,
// BridgeBoard::rmt_frame queues (pin,bits) at :980):
//   P4: full-map model at 0x500A2000 (esp32p4/src/periph.rs:898-936
//       RmtP4 wraps esp_periph::Rmt, PLL_F80M 80 MHz, signals 246..249);
//       native esp32p4/tests/rmt.rs
//       rmt_channels_deliver_colours_and_raise_p4_interrupts +
//       tests/rmt_rx.rs p4_rmt_rx_samples_gpio4_and_raises_rx_end PASS.
//   C5: compact map (esp32c5/src/periph.rs:1194 RmtC5=RmtCompact,
//       device_set 0x06 "RMT" src 55 at :1420); native
//       esp32c5/tests/rmt_rx.rs
//       c5_rmt_rx_samples_gpio4_through_compact_map_and_raises_rx_end +
//       tests/board.rs ws2812_from_rmt_bits PASS.
//   H2: compact map at 0x60007000 (esp32h2/src/periph.rs:471
//       RmtH2=RmtCompact new_with_clock 32 MHz at :742, device_set
//       0x07 "RMT" at :649); native esp32h2/tests/rmt.rs
//       rmt_channels_deliver_colours_and_raise_h2_interrupts +
//       tests/rmt_rx.rs h2_rmt_rx_samples_gpio4_through_compact_map_and_raises_rx_end PASS.
//   S31: model EXISTS — S3-map shared esp_periph::Rmt at 0x20355000
//       (esp32s31/src/counters.rs:255-266, ETS source 22, RMT_SIG0 246;
//       bus.rs:251-252,1317,1688); inline native tests in
//       esp32s31/src/soc.rs rmt_tx_frame_reaches_the_routed_board_pin
//       (:1928) + rmt_rx_pulse_packs_a_symbol_and_ends (:1952). BUT no
//       guest path: no esp32s31 board in arduino-esp32 core 3.3.10 (no
//       backend FQBN — boards-registry.ts esp32s31 no-arduino-compile
//       row) and no RMT FIXEDBIN fixture in public/firmware
//       (esp32s31-*-fixture.bin set: dac/touch/ledc/timers/psram/cam/
//       secread/espnow/usbhost/camcap/sleep/sdmmc/sdspi/lcd/wifi — none
//       drives RMT TX/RX). S31 runtime cells therefore test.skip with
//       that reason; a probe cell records the pinned-wasm truth
//       (bridge construct + rmt_take export + idle take == 0).
//
// Feature-detect: every live runtime cell first probes the served
// pinned wasm in-page (sha256 == PINNED_WASM_SHA256, esp32sim_new_bridge
// constructs the board arg, esp32sim_bridge_rmt_take export present).
// Where model/export is absent the cell test.skip()s with the verbatim
// probe facts as the reason — never a faked pass. Pins reuse the GPIOs
// proven wired on these boards by esp32sim-i2s-chips.spec.js on this
// pin (C5/H2 4/5/6, P4 20/21/22-23).
//
// Browser run 2026-12-15 (pin 1b3a5525..., preview :5467, serial,
// RMT_ONLY=tx,rx,probe, RAM gate avail 7693 MiB poll 1, 10 passed /
// 2 skipped in 6.3m):
//   PASS c5-tx activePixels=3/3 (NEO_DONE needle; HOST_RMT_TX:ch=4,
//        words=72; cpuFreq 240) |
//        h2-tx activePixels=3/3 (NEO_DONE needle; cpuFreq 96) |
//        p4-tx activePixels=3/3 (NEO_DONE needle; cpuFreq 360) |
//        c5-rx RMT_SYMS:34 firstLo:9000 (RMT_NEW:1/RMT_CB:1/RMT_EN:1;
//        lastButton POWER 0xE0E040BF) |
//        h2-rx RMT_SYMS:34 firstLo:9000 firstHi:4500 (POWER) |
//        p4-rx RMT_SYMS:33 firstLo:633 firstHi:1898 (POWER; the P4 guest
//        window starts mid-burst — still 33 decoded syms, asserted >10) |
//        probes c5/h2/p4/s31: shaOk, bridge constructs at
//        240M/96M/360M/320M Hz, rmt_take export present, idle take=0
//   SKIP s31-tx/s31-rx (no guest path, see above) — probe truth above.
//
// Env filter: RMT_ONLY=tx|rx or comma cell ids
// (c5-tx,c5-rx,h2-tx,h2-rx,p4-tx,p4-rx,s31-probe,...).

const ONLY_RAW = (process.env.RMT_ONLY || '').trim();
const ONLY = ONLY_RAW.split(',').map((s) => s.trim()).filter(Boolean);
const wanted = (id, kind) => !ONLY.length || ONLY.includes(id) || ONLY.includes(kind);

const PINNED_WASM_SHA256 = '3dd85acb1ae5145d77abeb0e4d129276227fa7910db34220a0a9149fd3fe0b6f';

// TX sketch: verbatim from esp32-virt-rmt.spec.js txCode (pin-parameterised).
const txCode = (c) => [
  '#include <Adafruit_NeoPixel.h>',
  `Adafruit_NeoPixel ring(3,${c.ring},NEO_GRB+NEO_KHZ800);`,
  `Adafruit_NeoPixel mat(3,${c.mat},NEO_GRB+NEO_KHZ800);`,
  'void setup(){ Serial.begin(115200); ring.begin(); mat.begin();',
  ' ring.setPixelColor(0,255,0,0); ring.setPixelColor(1,0,255,0); ring.setPixelColor(2,0,0,255); ring.show();',
  ' mat.setPixelColor(0,255,0,0); mat.setPixelColor(1,0,255,0); mat.setPixelColor(2,0,0,255); mat.show();',
  ' Serial.println("NEO_DONE"); }',
  'void loop(){ delay(1000); }',
].join('\n');

// RX sketch: verbatim from esp32-virt-rmt.spec.js (pin-parameterised).
// Re-arm discipline (verified live in that spec): loop() must re-arm
// promptly after each idle-threshold finish; a delay(50) re-arm loop is
// armed only ~17% of the time; rmt_receive() while RUNNING floods UART;
// idle finishes with num_symbols==0 must not print (needle takes first
// RMT_SYMS match); no `static` inside loop() (arduino-cli misparses it).
const rxCode = (c) => [
  '#include "driver/rmt_rx.h"',
  'static rmt_channel_handle_t chan=NULL;',
  'static rmt_symbol_word_t rxSyms[128];',
  'static const rmt_receive_config_t rxCfg={.signal_range_min_ns=1250,.signal_range_max_ns=10000000,.flags={.en_partial_rx=false}};',
  'static volatile int rxDone=0;',
  'static bool onRx(rmt_channel_handle_t ch, const rmt_rx_done_event_data_t *ed, void *u){',
  ' rxDone=1;',
  ' if(ed->num_symbols>0){ Serial.print("RMT_SYMS:"); Serial.print((int)ed->num_symbols);',
  ' Serial.print(" firstLo:"); Serial.print((int)ed->received_symbols[0].duration0); Serial.print(" firstHi:"); Serial.print((int)ed->received_symbols[0].duration1); Serial.println(""); }',
  ' return false; }',
  `void setup(){Serial.begin(115200);Serial.println("RMT_RX_READY");`,
  `rmt_rx_channel_config_t rc={.gpio_num=(gpio_num_t)${c.pin},.clk_src=RMT_CLK_SRC_DEFAULT,.resolution_hz=1000000,.mem_block_symbols=64,.intr_priority=0,.flags={.invert_in=false,.with_dma=false}};`,
  'esp_err_t e=rmt_new_rx_channel(&rc,&chan);Serial.print("RMT_NEW:");Serial.println(e==ESP_OK?1:0);',
  'rmt_rx_event_callbacks_t cbs={.on_recv_done=onRx};e=rmt_rx_register_event_callbacks(chan,&cbs,NULL);Serial.print("RMT_CB:");Serial.println(e==ESP_OK?1:0);',
  'e=rmt_enable(chan);Serial.print("RMT_EN:");Serial.println(e==ESP_OK?1:0);}',
  'static int rxArmed=0;',
  'void loop(){if(!rxArmed){rxDone=0;esp_err_t e=rmt_receive(chan,rxSyms,sizeof(rxSyms),&rxCfg);if(e==ESP_OK)rxArmed=1;else delay(5);}else if(rxDone)rxArmed=0;else delay(1);}',
].join('\n');

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('RMTCHIP_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

const customOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || {};
};

// In-page feature probe of the served pinned wasm (shape from
// esp32sim-i2s-chips.spec.js s31 probe): sha256 of
// /wasm/esp32sim-bridge.wasm, esp32sim_new_bridge(boardArg, len, 2, 0)
// construction, cpu Hz, esp32sim_bridge_rmt_take export + idle take.
async function probeBoard(page, boardArg) {
  return page.evaluate(async ({ sha, arg }) => {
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
    const emu = Number(withText(arg, (p, n) => w.esp32sim_new_bridge(p, n, 2, 0))) || 0;
    const out = {
      shaOk: digest === sha, bridge: emu || null,
      cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      rmtTakeExport: typeof w.esp32sim_bridge_rmt_take,
      takeIdle: null,
    };
    if (emu) {
      const cap = 64; const p2 = w.esp32sim_alloc(cap);
      if (typeof w.esp32sim_bridge_rmt_take === 'function') out.takeIdle = Number(w.esp32sim_bridge_rmt_take(emu, p2, cap));
      w.esp32sim_free(p2, cap);
      try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    }
    return out;
  }, { sha: PINNED_WASM_SHA256, arg: boardArg });
}

const probeSupported = (r) => Boolean(r && r.shaOk && r.bridge && r.rmtTakeExport === 'function');

const TX_BOARDS = [
  { id: 'c5-tx', key: 'c5', type: 'openhw-esp32c5', arg: 'esp32c5', cpuHz: 240000000, ring: 4, mat: 5 },
  { id: 'h2-tx', key: 'h2', type: 'openhw-esp32h2', arg: 'esp32h2', cpuHz: 96000000, ring: 4, mat: 5 },
  { id: 'p4-tx', key: 'p4', type: 'openhw-esp32p4', arg: 'esp32p4', cpuHz: 360000000, ring: 20, mat: 21 },
];
const RX_BOARDS = [
  { id: 'c5-rx', key: 'c5', type: 'openhw-esp32c5', arg: 'esp32c5', cpuHz: 240000000, pin: 6 },
  { id: 'h2-rx', key: 'h2', type: 'openhw-esp32h2', arg: 'esp32h2', cpuHz: 96000000, pin: 6 },
  { id: 'p4-rx', key: 'p4', type: 'openhw-esp32p4', arg: 'esp32p4', cpuHz: 360000000, pin: 23 },
];
const PROBE_BOARDS = [
  { id: 'c5-probe', key: 'c5', arg: 'esp32c5', cpuHz: 240000000 },
  { id: 'h2-probe', key: 'h2', arg: 'esp32h2', cpuHz: 96000000 },
  { id: 'p4-probe', key: 'p4', arg: 'esp32p4', cpuHz: 360000000 },
  { id: 's31-probe', key: 's31', arg: 'esp32s31', cpuHz: 320000000 },
];

test.describe('esp32sim RMT chips TX NeoPixel replay (C5/H2/P4 live; S31 skipped with reason)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of TX_BOARDS) {
    test(`TX ${c.id}: NeoPixel ring+matrix latch via RMT on ${c.type}`, async ({ page }) => {
      test.skip(!wanted(c.id, 'tx'), 'RMT_ONLY filter');
      const probe = await probeBoard(page, c.arg);
      console.log('RMTCHIP_TX_PROBE', c.id, JSON.stringify(probe));
      test.skip(!probeSupported(probe), `RMT model/export absent on ${c.arg}: ${JSON.stringify(probe)}`);
      expect(probe.cpuHz).toBe(c.cpuHz);
      const cfg = {
        components: [
          { id: 'board', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'ring1', type: 'openhw-neopixel-ring', attrs: {}, x: 420, y: 80 },
          { id: 'mat1', type: 'openhw-neopixel-matrix', attrs: {}, x: 420, y: 180 },
        ],
        wires: [
          { from: `board:${c.ring}`, to: 'ring1:DIN' }, { from: 'board:3V3', to: 'ring1:VCC' }, { from: 'board:GND', to: 'ring1:GND' },
          { from: `board:${c.mat}`, to: 'mat1:DIN' }, { from: 'board:3V3', to: 'mat1:VCC' }, { from: 'board:GND', to: 'mat1:GND' },
        ],
        code: txCode(c),
      };
      const setup = await page.evaluate((cc) => window.OpenHWE2E.setupCircuit(cc), cfg);
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 40000, selectTelemetry: ['ring1', 'mat1'], serialNeedle: 'NEO_DONE', telemetryMode: 'detail',
      }));
      console.log('RMTCHIP_TX', c.id, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 400),
        ring: customOf(verdict, 'ring1'), mat: customOf(verdict, 'mat1'),
      }).slice(0, 1200));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(Number(customOf(verdict, 'ring1').activePixels)).toBe(3);
      expect(Number(customOf(verdict, 'mat1').activePixels)).toBe(3);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }

  test.skip('TX s31-tx: NeoPixel ring+matrix latch via RMT on openhw-esp32s31 (no RMT guest firmware)', async () => {
    // Engine model exists (esp32s31/src/counters.rs:262 RMT@0x20355000,
    // soc.rs inline native TX/RX tests) but there is no guest path:
    // no esp32s31 board in arduino-esp32 core 3.3.10 (no backend
    // compile/FQBN) and no committed RMT FIXEDBIN fixture in
    // public/firmware (esp32s31-*-fixture.bin set has no RMT image).
    // Authoring one needs an IDF v6.1 FIXEDBIN build slot. The
    // s31-probe cell below records the pinned-wasm feature truth
    // (bridge construct + rmt_take export + idle take).
  });
});

test.describe('esp32sim RMT chips RX guest receive (C5/H2/P4 live; S31 skipped with reason)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of RX_BOARDS) {
    test(`RX ${c.id}: RMT RX decodes host IR burst on ${c.type}`, async ({ page }) => {
      test.skip(!wanted(c.id, 'rx'), 'RMT_ONLY filter');
      const probe = await probeBoard(page, c.arg);
      console.log('RMTCHIP_RX_PROBE', c.id, JSON.stringify(probe));
      test.skip(!probeSupported(probe), `RMT model/export absent on ${c.arg}: ${JSON.stringify(probe)}`);
      expect(probe.cpuHz).toBe(c.cpuHz);
      const cfg = {
        components: [
          { id: 'board', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'ir1', type: 'openhw-ir-receiver', attrs: {}, x: 420, y: 120 },
        ],
        wires: [
          { from: 'board:3V3', to: 'ir1:VCC' }, { from: 'board:GND', to: 'ir1:GND' }, { from: `board:${c.pin}`, to: 'ir1:OUT' },
        ],
        code: rxCode(c),
      };
      const setup = await page.evaluate((cc) => window.OpenHWE2E.setupCircuit(cc), cfg);
      expect(setup.ok).toBe(true);
      // ir-send events ride run() opts (catalog-sweep pattern), not setup cfg.
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 45000, selectTelemetry: ['ir1'], serialNeedle: 'RMT_SYMS:', telemetryMode: 'detail',
        events: [{ compId: 'ir1', event: { type: 'ir-send', button: 'POWER' }, afterMs: 8000 }],
      }));
      console.log('RMTCHIP_RX', c.id, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 700),
        ir: stateOf(verdict, 'ir1'),
      }).slice(0, 1400));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const serial = String(verdict.serial || '');
      expect(serial).toContain('RMT_NEW:1');
      expect(serial).toContain('RMT_CB:1');
      expect(serial).toContain('RMT_EN:1');
      const n = Number(serial.match(/RMT_SYMS:(\d+)/)?.[1]);
      expect(n).toBeGreaterThan(10);
      expect(String(stateOf(verdict, 'ir1').lastButton || '').toUpperCase()).toBe('POWER');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }

  test.skip('RX s31-rx: RMT RX decodes host IR burst on openhw-esp32s31 (no RMT RX guest firmware)', async () => {
    // Same guest-path blocker as s31-tx: no Arduino FQBN for esp32s31
    // and no committed RMT FIXEDBIN fixture that receives RMT RX and
    // prints RMT_SYMS. The engine model + idle rmt_take are probed
    // below, but no guest code exists to decode a burst — asserted
    // nowhere.
  });

  for (const c of PROBE_BOARDS) {
    test(`probe ${c.id}: pinned bridge constructs ${c.arg} + rmt_take export present, idle take 0 (feature truth)`, async ({ page }) => {
      test.skip(!wanted(c.id, 'probe'), 'RMT_ONLY filter');
      const r = await probeBoard(page, c.arg);
      console.log('RMTCHIP_PROBE', c.id, JSON.stringify(r));
      expect(r.shaOk).toBe(true);
      test.skip(!probeSupported(r), `RMT model/export absent on ${c.arg}: ${JSON.stringify(r)}`);
      expect(r.bridge).toBeTruthy();
      expect(r.cpuHz).toBe(c.cpuHz);
      expect(r.takeIdle).toBe(0);
    });
  }
});
