import { test, expect } from '@playwright/test';

// ADC-continuous (DIGI/DMA) cells for the remaining ⏳ boards in
// FEATURES.md (engine repo): ESP32(classic), S3, SC, CAM, C5, S31, P4, H2,
// plus ADC one-shot spots for C5, S31, H2. Env filter: ADCCONT_ONLY=<chip
// key esp32|s3|sc|cam|c5|s31|p4|h2> | cont | oneshot | probe.
//
// AUDIT (pre-existing coverage, not duplicated here):
// - tests/e2e/esp32-virt-mcpwm-adc.spec.js already covers ADC continuous
//   on esp32/sc/s3/c3/c6/cam (VIRT_ONLY=adccont) — but FEATURES.md marks
//   only C3/C6 ✅, and its classic/SC rows wire GPIO2 with ADC_CHANNEL_2.
//   On silicon/engine, classic ADC1_PINS[2]=GPIO38 (esp32/src/adc.rs:8),
//   so those two rows sample an undriven pad; classic ADC1 CH6=GPIO34.
//   This spec reuses that file's proven adc_continuous guest shape
//   (bit_width=12 forced: IDF5.5 rejects 0) with silicon-correct
//   channel->pad mapping per chip and asserts the same mid-rail band.
// - One-shot analogRead is already ✅ for classic/S3/C3/C6/SC/CAM
//   (esp32-adc.spec.js, esp32-cam-adc.spec.js, esp32sim-chips.spec.js
//   matrix, esp32sc-vs-esp32.spec.js) and P4 (esp32sim-chips.spec.js
//   'openhw-esp32p4 ADC host stimulus cell'). Only C5/S31/H2 one-shot
//   spots are new here.
//
// STIMULUS (host truth, same pump as the green cells): a default
// openhw-potentiometer wired SIG->ADC pad, 3V3->pot:1, GND->pot:2.
// Runner driveEsp32Adc (esp32sc-runner.ts) solves the wiper volts and
// calls esp32sim_bridge_adc_set(emu, gpio, raw12) every tick, gated by
// CHIP_CONFIG.adcPins via adcGpio(). All pads below are in their chip's
// adcPins list and in the engine's adc_set_raw accept set:
//   classic/SC/CAM ADC1 CH6=GPIO34 (esp32/src/adc.rs:8 ADC1_PINS)
//   S3        ADC1 CH1=GPIO2  (esp-periph sar_adc.rs:225, ch+1)
//   C5        ADC1 CH1=GPIO2  (arduino-esp32 3.3.10 esp32c5-libs
//                              soc/esp32c5 adc_channel.h:12-13
//                              ADC1_GPIO2_CHANNEL 1; engine SarAdc::new_c5
//                              pin table GPIO1..6 in pin 80f01864, d7042379)
//   P4        ADC1 CH0=GPIO16 (esp32p4/src/periph.rs:470-471, soc.rs:296)
//   H2        ADC1 CH1=GPIO2  (esp-periph sar_adc.rs:218, GPIO1..5)
//   S31       ADC1 CH0=GPIO42 (esp32s31/src/analog_sensors.rs:32,
//                              soc.rs:1300 pads 42..=57) — guest BLOCKED,
//                              see probe/skip cells below.
// Default pot wiper sits mid-rail (~1.65 V) -> 12-bit codes near 2048
// (classic_code atten-12 gives 1872 at 1.65 V, esp32/src/adc.rs tests).
// Continuous asserts: AC_START:1 token + >=3 settled ADC_CONT samples,
// every settled sample inside 800..3200 (the virt spec's proven band).

const ONLY = process.env.ADCCONT_ONLY || '';
const contPick = (list) => list.filter((c) => !ONLY || ONLY === 'cont' || ONLY === c.key);
const shotPick = (list) => list.filter((c) => !ONLY || ONLY === 'oneshot' || ONLY === c.key);

// {key, board type, wired GPIO, ADC1 channel} — silicon mapping above.
// LIVE on pin 80f01864 (engine commits in pin, per-chip):
//  classic/sc/cam: DIGI I2S RX_START+lane e817e547 (was, on pin 59d87497:
//   AC_NEW/CFG/START:1 then silence >=90 s, no frames, no AC_READ_ERR).
//  s3: DIGI packing ch[16:13] d7042379 (was silence after AC_START:1).
//  c5: DIGI packing ch[16:13] d7042379 + SarAdc::new_c5 pin table
//   GPIO1..6 d7042379 (was no frames + pin=ch off-by-one vs CH1=GPIO2).
//  p4: FIFO drain+packing facbc527/7b869c70 (was AC_READ_ERR:263 x3,
//   SarAdcP4 FIFO never drained, no adc_dma_step caller).
//  h2: self-cal disabled-ch ee3eeb85 + packing c51b3324 (was guest
//   never prints ADC_CONT_READY, serial ends at 'entry 0x4083c2d0').
const ADC_CONT_CHIPS = [
  { key: 'esp32', type: 'openhw-esp32', pin: 34, chan: 6 },
  { key: 'sc', type: 'openhw-esp32sc', pin: 34, chan: 6 },
  { key: 's3', type: 'openhw-esp32s3', pin: 2, chan: 1 },
  { key: 'cam', type: 'openhw-esp32-cam', pin: 34, chan: 6 },
  { key: 'c5', type: 'openhw-esp32c5', pin: 2, chan: 1 },
  { key: 'p4', type: 'openhw-esp32p4', pin: 16, chan: 0 },
  { key: 'h2', type: 'openhw-esp32h2', pin: 2, chan: 1 },
];

// Same guest shape as esp32-virt-mcpwm-adc.spec.js adcCode (proven on
// C3/C6): IDF5 adc_continuous DIGI driver, TYPE1 format request,
// read_parse handles per-chip TYPE1/TYPE2 packing.
const adcCode = (c) => [
  '#include "esp_adc/adc_continuous.h"',
  '#define ADC_UNIT_USED ADC_UNIT_1',
  `#define ADC_CHAN_USED ADC_CHANNEL_${c.chan}`,
  'static adc_continuous_handle_t h=NULL;',
  'void setup(){Serial.begin(115200);Serial.println("ADC_CONT_READY");',
  'adc_continuous_handle_cfg_t hc={.max_store_buf_size=1024,.conv_frame_size=256,.flags={.flush_pool=1}};',
  'esp_err_t e=adc_continuous_new_handle(&hc,&h);Serial.print("AC_NEW:");Serial.println(e==ESP_OK?1:0);',
  'static adc_digi_pattern_config_t pat={.atten=ADC_ATTEN_DB_12,.channel=ADC_CHAN_USED,.unit=ADC_UNIT_USED,.bit_width=12};',
  'adc_continuous_config_t cc={.pattern_num=1,.adc_pattern=&pat,.sample_freq_hz=20000,.conv_mode=ADC_CONV_SINGLE_UNIT_1,.format=ADC_DIGI_OUTPUT_FORMAT_TYPE1};',
  'e=adc_continuous_config(h,&cc);Serial.print("AC_CFG:");Serial.println(e==ESP_OK?1:0);',
  'e=adc_continuous_start(h);Serial.print("AC_START:");Serial.println(e==ESP_OK?1:0);}',
  'static int errShown=0;',
  'void loop(){adc_continuous_data_t out[32];uint32_t n=0;esp_err_t e=adc_continuous_read_parse(h,out,32,&n,200);',
  'if(e!=ESP_OK&&errShown<3){Serial.print("AC_READ_ERR:");Serial.println((int)e);errShown++;}',
  'if(e==ESP_OK){for(uint32_t i=0;i<n;i++){if(out[i].channel==' + c.chan + '){Serial.print("ADC_CONT:");Serial.println((int)out[i].raw_data);break;}}}delay(300);}',
].join('\n');

const ONESHOT_CHIPS = [
  // LIVE on pin 80f01864:
  //  C5: SarAdc::new_c5 pin table GPIO1..6 d7042379 — analogRead(2) ->
  //   ADC1 CH1 (silicon GPIO2, adc_channel.h:12-13). Was, pin 59d87497:
  //   sustained ONESHOT_VAL:0 (SarAdc::new(true) pin=ch sampled pad1
  //   while pump drove pad2; bridge_adc_set(2,2048) probe rc=0).
  //  H2: self-cal disabled-ch ee3eeb85 + packing c51b3324. Was, pin
  //   59d87497: guest never reaches setup (entry 0x4083c2d0, no
  //   ADCSHOT_READY in 120s).
  { key: 'c5', type: 'openhw-esp32c5', pin: 2 },
  { key: 'h2', type: 'openhw-esp32h2', pin: 2 },
];

const oneshotCode = (c) => [
  'void setup(){Serial.begin(115200);Serial.println("ADCSHOT_READY");analogReadResolution(12);}',
  `void loop(){int v=analogRead(${c.pin});Serial.print("ONESHOT_VAL:");Serial.println(v);delay(500);}`,
].join('\n');

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('ADCCONT_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

const potCircuit = (type, pin, code, boardAttrs = {}) => ({
  components: [
    { id: 'board', type, attrs: boardAttrs, x: 100, y: 100 },
    { id: 'pot1', type: 'openhw-potentiometer', attrs: {}, x: 430, y: 120 },
  ],
  wires: [
    { from: `board:GPIO${pin}`, to: 'pot1:SIG' },
    { from: 'board:3V3', to: 'pot1:1' },
    { from: 'board:GND', to: 'pot1:2' },
  ],
  code,
});

test.describe('ADC continuous DIGI reads mid-rail pot (classic/SC/S3/CAM/C5/P4/H2)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of contPick(ADC_CONT_CHIPS)) {
    test(`ADC continuous on ${c.type} (GPIO${c.pin} ADC1 CH${c.chan})`, async ({ page }) => {
      const setup = await page.evaluate(
        (cfg) => window.OpenHWE2E.setupCircuit(cfg),
        potCircuit(c.type, c.pin, adcCode(c)),
      );
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, selectTelemetry: ['pot1'], serialNeedle: 'ADC_CONT:', telemetryMode: 'detail',
      }));
      console.log('ADCCONT_VERDICT', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 600),
      }));
      expect(verdict.ok).toBe(true);
      // Snapshot/log BEFORE the pass assert so a missing-needle run still
      // leaves verbatim tail evidence (AC_READ_ERR / last guest lines).
      const snapEarly = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      console.log('ADCCONT_SNAPTAIL', c.key, JSON.stringify({
        tail: String(snapEarly?.serialText || '').slice(-300),
      }));
      expect(verdict.pass).toBe(true);
      // verdict.serial is capped; conversion values stream past it —
      // read the snapshot tail (full recent serial), virt-spec pattern.
      const snap = snapEarly || await page.evaluate(() => window.OpenHWE2E.snapshot());
      const full = String(snap?.serialText || '') + String(verdict.serial || '');
      console.log('ADCCONT_TAIL', c.key, JSON.stringify({
        hasStart: full.includes('AC_START:1'),
        err: full.match(/AC_READ_ERR:-?\d+/)?.[0] || null,
        tail: full.slice(-300),
      }));
      expect(full).toContain('AC_NEW:1');
      expect(full).toContain('AC_CFG:1');
      expect(full).toContain('AC_START:1');
      // Newline-terminated tokens only: verdict.serial is capped at
      // slice(0,4000) (SimulatorPage.jsx OpenHWE2E.run) so its trailing
      // ADC_CONT:<prefix> (e.g. :204/:20/:2 of :2047/:2048) is a truncated
      // cap artifact, not a guest line — proven 2026-12-15 pin 80f01864
      // (first run: esp32/sc/cam/s3/h2 failed only on that partial).
      // Bands/counts below unchanged; every completed line still asserted.
      const vals = [...full.matchAll(/ADC_CONT:(\d+)\r?\n/g)].map((m) => Number(m[1]));
      console.log('ADCCONT_VALS', c.key, JSON.stringify(vals.slice(0, 12)));
      expect(vals.length).toBeGreaterThanOrEqual(3);
      for (const v of vals.slice(2)) { expect(v).toBeGreaterThan(800); expect(v).toBeLessThan(3200); }
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});

test.describe('ADC one-shot spots (C5/H2 analogRead tracks mid-rail pot)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of shotPick(ONESHOT_CHIPS)) {
    test(`ADC one-shot analogRead on ${c.type} (GPIO${c.pin})`, async ({ page }) => {
      const setup = await page.evaluate(
        (cfg) => window.OpenHWE2E.setupCircuit(cfg),
        potCircuit(c.type, c.pin, oneshotCode(c)),
      );
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, selectTelemetry: ['pot1'], serialNeedle: 'ONESHOT_VAL:', telemetryMode: 'detail',
      }));
      console.log('ADCSHOT_VERDICT', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 600),
      }));
      expect(verdict.ok).toBe(true);
      const snapEarly = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      console.log('ADCSHOT_SNAPTAIL', c.key, JSON.stringify({
        tail: String(snapEarly?.serialText || '').slice(-300),
      }));
      expect(verdict.pass).toBe(true);
      const snap = snapEarly || await page.evaluate(() => window.OpenHWE2E.snapshot());
      const full = String(snap?.serialText || '') + String(verdict.serial || '');
      console.log('ADCSHOT_TAIL', c.key, JSON.stringify({ tail: full.slice(-300) }));
      // Newline-terminated tokens only (see cont note above): the
      // slice(0,4000) cap artifact ONESHOT_VAL:<prefix> is not a line.
      const vals = [...full.matchAll(/ONESHOT_VAL:(\d+)\r?\n/g)].map((m) => Number(m[1]));
      console.log('ADCSHOT_VALS', c.key, JSON.stringify(vals.slice(0, 12)));
      expect(vals.length).toBeGreaterThan(0);
      const settled = vals.slice(4);
      expect(settled.length).toBeGreaterThan(0);
      // Same proven band as esp32-adc.spec.js / P4 one-shot cell:
      // default mid-rail pot settles near 2048 (12-bit).
      for (const v of settled) expect(Math.abs(v - 2048)).toBeLessThan(500);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});

// Feature-detect on the PINNED wasm: esp32sim_bridge_adc_set must accept
// each chip's wired ADC pad (rc=0) and reject an over-range count (rc=1).
// This is the exact seam runner driveEsp32Adc pumps; a chip failing here
// can never pass a guest cell regardless of guest code.
test.describe('bridge_adc_set feature-detect (pinned wasm, all target chips)', () => {
  test.setTimeout(180000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('pinned bridge accepts the wired ADC pad on esp32/s3/sc/cam/c5/p4/h2/s31', async ({ page }) => {
    test.skip(!!ONLY && ONLY !== 'probe' && ONLY !== 's31', 'ADCCONT_ONLY filter');
    const r = await page.evaluate(async () => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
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
      // [key, engine board arg, flashMb, psramMb, wired ADC pad]
      const chips = [
        ['esp32', 'esp32', 4, 0, 34],
        ['sc', 'esp32', 4, 0, 34],
        ['s3', 'none', 4, 2, 2], // CHIP_CONFIG.esp32s3 board arg is 'none'
        ['cam', 'ai-thinker-cam', 4, 4, 34],
        ['c5', 'esp32c5', 4, 0, 2],
        ['p4', 'esp32p4', 2, 0, 16],
        ['h2', 'esp32h2', 4, 0, 2],
        ['s31', 'esp32s31', 2, 0, 42],
      ];
      const out = { hasAdcSet: typeof w.esp32sim_bridge_adc_set === 'function', chips: {} };
      for (const [key, board, flashMb, psramMb, pin] of chips) {
        const emu = Number(withText(board, (p, n) => w.esp32sim_new_bridge(p, n, flashMb, psramMb))) || 0;
        const cell = { bridge: emu || null };
        if (emu && out.hasAdcSet) {
          cell.setPad2048 = Number(w.esp32sim_bridge_adc_set(emu, pin, 2048));
          cell.setPad4096 = Number(w.esp32sim_bridge_adc_set(emu, pin, 4096));
          try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
        }
        out.chips[key] = cell;
      }
      return out;
    });
    console.log('ADC_BRIDGE_PROBE_ALL', JSON.stringify(r));
    expect(r.hasAdcSet).toBe(true);
    for (const cell of Object.values(r.chips)) {
      expect(cell.bridge).toBeTruthy();
      expect(cell.setPad2048).toBe(0);
      expect(cell.setPad4096).toBe(1);
    }
  });
});

// ESP32-S31: engine seam exists (bridge_adc_set accepts GPIO42..57,
// pinned wasm host_bridge test bridge_adc_set_feeds_p4_and_s31_*), and
// this lane widened runner CHIP_CONFIG.esp32s31.adcPins [] -> 42..57 so
// driveEsp32Adc/adcGpio no longer gate the pads out. But there is NO
// guest path to exercise it through today: arduino-esp32 3.3.10 has no
// esp32s31 board (no BOARD_FQBN, simulatorConstants.js esp32s31 note)
// and public/firmware carries no ADC FIXEDBIN fixture. So: a live
// bridge-level probe (pinned-wasm exports, no guest) + guest cells
// skipped with reason — never a serial-only fake pass.
test.describe('ESP32-S31 ADC seam (bridge probe live; guest BLOCKED no FQBN/fixture)', () => {
  test.setTimeout(180000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('pinned bridge esp32sim_bridge_adc_set accepts S31 pads 42..57 only', async ({ page }) => {
    test.skip(!!ONLY && ONLY !== 'probe' && ONLY !== 's31', 'ADCCONT_ONLY filter');
    const r = await page.evaluate(async () => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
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
      const emu = Number(withText('esp32s31', (p, n) => w.esp32sim_new_bridge(p, n, 2, 0))) || 0;
      const out = {
        hasAdcSet: typeof w.esp32sim_bridge_adc_set === 'function',
        bridge: emu || null,
        cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      };
      if (emu && out.hasAdcSet) {
        out.set42raw1234 = Number(w.esp32sim_bridge_adc_set(emu, 42, 1234));
        out.set57raw7 = Number(w.esp32sim_bridge_adc_set(emu, 57, 7));
        out.set41raw1 = Number(w.esp32sim_bridge_adc_set(emu, 41, 1));
        out.set58raw1 = Number(w.esp32sim_bridge_adc_set(emu, 58, 1));
        out.set42raw4096 = Number(w.esp32sim_bridge_adc_set(emu, 42, 4096));
        try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
      }
      return out;
    });
    console.log('ADCS31_BRIDGE_PROBE', JSON.stringify(r));
    expect(r.hasAdcSet).toBe(true);
    expect(r.bridge).toBeTruthy();
    expect(r.cpuHz).toBe(320000000);
    expect(r.set42raw1234).toBe(0);
    expect(r.set57raw7).toBe(0);
    expect(r.set41raw1).toBe(1);
    expect(r.set58raw1).toBe(1);
    expect(r.set42raw4096).toBe(1);
  });

  test.skip('ADC continuous on openhw-esp32s31 (BLOCKED: no esp32s31 Arduino FQBN and no ADC FIXEDBIN fixture; bridge seam probed above, runner adcPins 42..57)', async () => {});
  test.skip('ADC one-shot on openhw-esp32s31 (BLOCKED: no esp32s31 Arduino FQBN and no ADC FIXEDBIN fixture; bridge seam probed above, runner adcPins 42..57)', async () => {});
});
