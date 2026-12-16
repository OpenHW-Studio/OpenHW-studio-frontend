import { test, expect } from '@playwright/test';

// I2S TX capture + RX stimulus cells for the esp32sim chip boards beyond
// the proven classic/S3 paths (esp32-i2s-tx.spec.js: classic TX legacy
// sketch; esp32sc-i2s.spec.js: S3 TX i2s_std + C3/C6 ABI skips;
// esp32-virt-i2s-mic.spec.js: classic/S3/C3/C6 INMP441 RX exact pattern).
//
// Runner audit (esp32sc-runner.ts, md 65a6c69b; no runner change made):
//   TX: driveEsp32I2s() drains esp32sim_bridge_i2s_take(port 0) and feeds
//       every DAC model's onI2SFrame — chip-generic, no per-board gate.
//       C3/C6 un-skipped on pin 697def4b: the stale "Soc::audio() empty
//       slice" reason (old esp32c3/src/soc.rs:268 / esp32c6/src/soc.rs:245,
//       pin 59d87497) no longer holds. Verified mechanism: C3
//       esp32c3/src/soc.rs:335 audio()->I2s sink, C6 esp32c6/src/soc.rs:325,
//       bridge esp32sim_bridge_i2s_take wasm/src/host_bridge.rs:1981.
//       Engine native tests c3_i2s_tx_guest_mmio_start_captures_to_audio /
//       c6 twin PASS (engine 484bad6e); 697def4b source (e6bef267)
//       contains the C3/C6 TX model.
//   RX: driveEsp32I2sRx() polls the first wired mic model
//       (onMicrophoneRequest) and pushes stereo i16 via the i2sPcm
//       service (esp32sim_bridge_i2s_feed, _pcm alias fallback) — also
//       chip-generic, gated only on bridgeLive. This spec feeds it via a
//       real wired INMP441 model, exactly like the proven mic spec.
// Pinned-wasm feature probe (Node, 2026-12-15, sha 59d87497...):
//   exports esp32sim_bridge_i2s_{feed,pcm,take} all present;
//   esp32sim_new_bridge constructs esp32/esp32c3/esp32c6/esp32c5/
//   esp32s31/esp32p4/esp32h2/ai-thinker-cam (P4 @360MHz, H2 @96MHz);
//   idle i2s_feed(8B) rc=2 frames on every board EXCEPT esp32p4 rc=-1.
//   The P4 RX cell therefore feature-detects in-browser and skips with
//   the verbatim rc instead of faking a pass.
// P4-TX/P4-RX/C5-RX/H2-RX un-skipped on pin 1b3a5525 (source 094cc4c5):
//   the stale 59d87497 reasons no longer hold. Verified mechanism:
//   P4 I2S0/I2S2 modelled (periph device_set 0x500c6 + CTRL11-19
//   clocks) + RX pump + feed ports 0-2 (engine native
//   p4_i2s0_tx_gdma_out_captures_left_channel_to_audio,
//   p4_i2s_rx_feed_delivers_pcm_to_i2s0_guest_dma, host_bridge
//   i2s_feed_accepts_pcm_on_p4_ports_0_to_2 PASS);
//   C5/H2 RX v2 field layout (BITS_MOD[18:14]) + PCR clocks
//   (C5 PCR RX +0x80/+0x84; engine native
//   c5/h2_host_pcm_reaches_guest_dma_rx_buffer PASS).
// ESP32-S31 has no Arduino FQBN (core 3.3.10) and no committed I2S
// FIXEDBIN fixture (public/firmware esp32s31-*-fixture.bin list has
// dac/touch/ledc/... but no i2s image; the dac fixture is the LP DAC,
// not I2S), so S31 TX/RX runtime cells are test.skip with that reason;
// a live construct+feed probe cell records the feature-detect truth.
//
// Browser run 2026-12-15 (pin 59d87497..., preview :5397, serial):
//   PASS sc-tx  frames=2041025 | cam-tx frames=2039686 |
//        c5-tx  frames=1927810 | h2-tx  frames=2069269 |
//        cam-rx MIC_RX_OK:4660,-2345,22136,4369,-30000,30000,-1,1
//   FAIL->skip p4-tx: guest I2S_READY/NEW:1/INIT:1 then no EN:/
//        I2S_FRAMES_SENT in 90 s, dac frames=0 (enable never completes)
//   FAIL->skip c5-rx, h2-rx: MIC_INIT:1/MIC_EN:1 then MIC_READ:0:0
//        forever — i2s_channel_read returns ESP_OK/0 bytes; fed PCM
//        (idle feed rc=2) never reaches the guest RX buffer. The
//        gap is engine GDMA-IN delivery on C5/H2, not the runner.
//
// Browser run 2026-12-15 (pin 697def4b..., preview :5423, serial,
// I2SCHIPS_ONLY=c3-tx,c6-tx, RAM gate avail 9032 MiB double-checked):
//   PASS c3-tx frames=2082785 (NEW:1/INIT:1/EN:1/W:64/I2S_FRAMES_SENT) |
//        c6-tx frames=2076029 (NEW:1/INIT:1/EN:1/W:64/I2S_FRAMES_SENT)
//
// Browser run 2026-12-15 (pin 1b3a5525..., preview :5453, serial,
// I2SCHIPS_ONLY=p4-tx,p4-rx,c5-rx,h2-rx, RAM gate avail 7321/7471 MiB
// double-checked):
//   PASS p4-tx frames=996621 (NEW:1/INIT:1/EN:1/W:64/I2S_FRAMES_SENT) |
//        p4-rx MIC_RX_OK:4660,-2345,22136,4369,-30000,30000,-1,1 |
//        c5-rx MIC_RX_OK:4660,-2345,22136,4369,-30000,30000,-1,1 |
//        h2-rx MIC_RX_OK:4660,-2345,22136,4369,-30000,30000,-1,1
//
// Env filter: I2SCHIPS_ONLY=sc-tx,cam-rx,... (cell ids below).

const ONLY = (process.env.I2SCHIPS_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const wanted = (id) => !ONLY.length || ONLY.includes(id);

const PINNED_WASM_SHA256 = '3dd85acb1ae5145d77abeb0e4d129276227fa7910db34220a0a9149fd3fe0b6f';
const PATTERN = '4660,-2345,22136,4369,-30000,30000,-1,1'; // mic models' idle frames

// i2s_std TX sketch (shape from esp32sc-i2s.spec.js, proven on S3).
const txCode = (bck, ws, dout) => [
  '#include <driver/i2s_std.h>',
  'static i2s_chan_handle_t tx;',
  'void setup(){Serial.begin(115200);Serial.println("I2S_READY");',
  'i2s_chan_config_t cc=I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0,I2S_ROLE_MASTER);',
  'esp_err_t e=i2s_new_channel(&cc,&tx,NULL);Serial.print("NEW:");Serial.println(e==ESP_OK?1:0);',
  `i2s_std_config_t sc={.clk_cfg=I2S_STD_CLK_DEFAULT_CONFIG(44100),.slot_cfg=I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT,I2S_SLOT_MODE_STEREO),.gpio_cfg={.mclk=I2S_GPIO_UNUSED,.bclk=(gpio_num_t)${bck},.ws=(gpio_num_t)${ws},.dout=(gpio_num_t)${dout},.din=I2S_GPIO_UNUSED}};`,
  'e=i2s_channel_init_std_mode(tx,&sc);Serial.print("INIT:");Serial.println(e==ESP_OK?1:0);',
  'e=i2s_channel_enable(tx);Serial.print("EN:");Serial.println(e==ESP_OK?1:0);',
  'uint8_t pcm[64];for(int i=0;i<64;i++)pcm[i]=(i&1)?0x40:0x80;size_t w=0;',
  'for(int f=0;f<16;f++){e=i2s_channel_write(tx,pcm,sizeof(pcm),&w,1000);if(e!=ESP_OK)break;}',
  'Serial.print("W:");Serial.println((int)w);Serial.println("I2S_FRAMES_SENT");}',
  'void loop(){delay(100);}',
].join('\n');

// i2s_std RX sketch (verbatim shape from esp32-virt-i2s-mic.spec.js).
const micCode = (bck, ws, din) => [
  '#include "driver/i2s_std.h"',
  'static i2s_chan_handle_t rx=NULL;',
  'static const int16_t PAT[8]={0x1234,-2345,0x5678,0x1111,-30000,30000,-1,1};',
  'int16_t micBuf[128];',
  'int micShown=0;',
  'void setup(){Serial.begin(115200);Serial.println("MIC_RX_READY");',
  'i2s_chan_config_t ccfg=I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0,I2S_ROLE_MASTER);ccfg.dma_desc_num=6;ccfg.dma_frame_num=64;',
  'esp_err_t e=i2s_new_channel(&ccfg,NULL,&rx);Serial.print("MIC_NEW:");Serial.println(e==ESP_OK?1:0);if(e!=ESP_OK)return;',
  `i2s_std_config_t scfg={.clk_cfg=I2S_STD_CLK_DEFAULT_CONFIG(16000),.slot_cfg=I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT,I2S_SLOT_MODE_STEREO),.gpio_cfg={.mclk=I2S_GPIO_UNUSED,.bclk=(gpio_num_t)${bck},.ws=(gpio_num_t)${ws},.dout=I2S_GPIO_UNUSED,.din=(gpio_num_t)${din}}};`,
  'scfg.slot_cfg.slot_mask=I2S_STD_SLOT_BOTH;',
  'e=i2s_channel_init_std_mode(rx,&scfg);Serial.print("MIC_INIT:");Serial.println(e==ESP_OK?1:0);if(e!=ESP_OK)return;',
  'e=i2s_channel_enable(rx);Serial.print("MIC_EN:");Serial.println(e==ESP_OK?1:0);}',
  'void loop(){size_t got=0;esp_err_t e=i2s_channel_read(rx,micBuf,sizeof(micBuf),&got,pdMS_TO_TICKS(2000));',
  'if(e!=ESP_OK||got==0){Serial.print("MIC_READ:");Serial.print(e==ESP_OK?1:0);Serial.print(":");Serial.println((int)got);delay(200);return;}',
  'int n=(int)(got/2);',
  'if(!micShown&&n>=8){micShown=1;Serial.print("MIC_FIRST8:");for(int i=0;i<8;i++){if(i)Serial.print(",");Serial.print((int)micBuf[i]);}Serial.println("");}',
  'for(int i=0;i+8<=n;i++){int ok=1;for(int k=0;k<8;k++){if(micBuf[i+k]!=PAT[k]){ok=0;break;}}',
  'if(ok){Serial.print("MIC_RX_OK:");for(int k=0;k<8;k++){if(k)Serial.print(",");Serial.print((int)micBuf[i+k]);}Serial.println("");delay(1000);return;}}',
  'Serial.print("MIC_NOMATCH:");Serial.println(n);delay(100);}',
].join('\n');

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('I2SCHIP_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

async function runTx(page, cell) {
  const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
    components: [
      { id: 'board', type: cell.type, attrs: {}, x: 100, y: 100 },
      { id: 'dac1', type: 'openhw-max98357', attrs: {}, x: 450, y: 120 },
    ],
    wires: [
      { from: `board:${cell.ws}`, to: 'dac1:LRC' },
      { from: `board:${cell.bck}`, to: 'dac1:BCLK' },
      { from: `board:${cell.dout}`, to: 'dac1:DIN' },
      { from: 'board:3V3', to: 'dac1:VIN' },
      { from: 'board:GND.1', to: 'dac1:GND' },
    ],
    code: txCode(cell.bck, cell.ws, cell.dout),
  });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(() => window.OpenHWE2E.run({
    forMs: 90000, serialNeedle: 'I2S_FRAMES_SENT', selectTelemetry: ['dac1'], telemetryMode: 'detail',
  }));
  const st = (verdict.liveOop || {}).dac1 || {};
  console.log('I2SCHIP_TX', cell.id, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    serial: String(verdict.serial || '').slice(0, 600),
    dacTotalFrameCount: st.totalFrameCount, dacPeak: st.peakAmplitude,
  }).slice(0, 1500));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  const serial = String(verdict.serial || '');
  expect(serial).toContain('NEW:1');
  expect(serial).toContain('INIT:1');
  expect(serial).toContain('EN:1');
  expect(serial).toContain('I2S_FRAMES_SENT');
  // Host truth: guest DMA frames decoded by the wired DAC model.
  expect(Number(st.totalFrameCount || 0)).toBeGreaterThan(0);
  await page.evaluate(() => window.OpenHWE2E.stop());
}

async function runRx(page, cell) {
  const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
    components: [
      { id: 'board', type: cell.type, attrs: {}, x: 100, y: 100 },
      { id: 'mic1', type: 'openhw-inmp441', attrs: {}, x: 450, y: 120 },
    ],
    wires: [
      { from: 'board:3V3', to: 'mic1:VDD' }, { from: 'board:GND.1', to: 'mic1:GND' },
      { from: 'board:GND.1', to: 'mic1:L/R' },
      { from: `board:${cell.ws}`, to: 'mic1:WS' }, { from: `board:${cell.bck}`, to: 'mic1:SCK' },
      { from: `board:${cell.din}`, to: 'mic1:SD' },
    ],
    code: micCode(cell.bck, cell.ws, cell.din),
  });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(() => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: 'MIC_RX_OK:', telemetryMode: 'detail',
  }));
  console.log('I2SCHIP_RX', cell.id, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    serial: String(verdict.serial || '').slice(0, 900),
  }).slice(0, 1800));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  const serial = String(verdict.serial || '');
  expect(serial).toContain('MIC_INIT:1');
  expect(serial).toContain('MIC_EN:1');
  // Exact word pattern received over I2S RX (host stimulus -> guest).
  expect(serial).toContain(`MIC_RX_OK:${PATTERN}`);
  await page.evaluate(() => window.OpenHWE2E.stop());
}

const TX_BOARDS = [
  { id: 'sc-tx', key: 'sc', type: 'openhw-esp32sc', bck: 26, ws: 25, dout: 22 },
  { id: 'cam-tx', key: 'cam', type: 'openhw-esp32-cam', bck: 26, ws: 25, dout: 22 },
  { id: 'c3-tx', key: 'c3', type: 'openhw-esp32c3', bck: 4, ws: 5, dout: 6 },
  { id: 'c6-tx', key: 'c6', type: 'openhw-esp32c6', bck: 6, ws: 7, dout: 8 },
  { id: 'c5-tx', key: 'c5', type: 'openhw-esp32c5', bck: 4, ws: 5, dout: 6 },
  { id: 'h2-tx', key: 'h2', type: 'openhw-esp32h2', bck: 4, ws: 5, dout: 6 },
  { id: 'p4-tx', key: 'p4', type: 'openhw-esp32p4', bck: 20, ws: 21, dout: 22 },
];
const RX_BOARDS = [
  { id: 'cam-rx', key: 'cam', type: 'openhw-esp32-cam', bck: 26, ws: 25, din: 21 },
  { id: 'p4-rx', key: 'p4', type: 'openhw-esp32p4', bck: 20, ws: 21, din: 23 },
  { id: 'c5-rx', key: 'c5', type: 'openhw-esp32c5', bck: 4, ws: 5, din: 6 },
  { id: 'h2-rx', key: 'h2', type: 'openhw-esp32h2', bck: 4, ws: 5, din: 6 },
];

test.describe('esp32sim I2S chips TX capture (SC/CAM/C3/C6/C5/H2/P4 live; S31 skipped with reason)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const cell of TX_BOARDS) {
    test(`TX ${cell.id}: ${cell.type} guest I2S TX -> MAX98357 frame count`, async ({ page }) => {
      test.skip(!wanted(cell.id), 'I2SCHIPS_ONLY filter');
      await runTx(page, cell);
    });
  }

  test.skip('TX s31-tx: openhw-esp32s31 I2S host frame (no I2S guest firmware)', async () => {
    // No esp32s31 board in arduino-esp32 core 3.3.10 (no backend
    // compile/FQBN) and no committed I2S FIXEDBIN fixture in
    // public/firmware (esp32s31-*-fixture.bin set: dac = LP DAC, not
    // I2S; touch/ledc/timers/psram/cam/secread/espnow/usbhost/camcap/
    // sleep — none drives I2S TX). Authoring one needs an IDF v6.1
    // FIXEDBIN build slot. The s31 probe cell below records the
    // pinned-wasm feature truth (bridge construct + idle feed rc).
  });
});

test.describe('esp32sim I2S chips RX stimulus (CAM/P4/C5/H2 live; S31 skipped with reason)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const cell of RX_BOARDS) {
    test(`RX ${cell.id}: INMP441 host stimulus -> ${cell.type} guest exact pattern`, async ({ page }) => {
      test.skip(!wanted(cell.id), 'I2SCHIPS_ONLY filter');
      await runRx(page, cell);
    });
  }

  test.skip('RX s31-rx: INMP441 host stimulus -> openhw-esp32s31 guest (no I2S RX guest firmware)', async () => {
    // Same firmware blocker as s31-tx: no Arduino FQBN for esp32s31
    // and no committed I2S FIXEDBIN fixture that reads I2S RX. Idle
    // bridge_i2s_feed accepts frames (probe below), but no guest code
    // exists to read them and print the pattern — asserted nowhere.
  });

  test('probe s31: pinned bridge constructs esp32s31 + idle I2S feed accepts (feature truth, not TX/RX proof)', async ({ page }) => {
    test.skip(!wanted('s31-probe'), 'I2SCHIPS_ONLY filter');
    const r = await page.evaluate(async (sha) => {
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
      const emu = Number(withText('esp32s31', (p, n) => w.esp32sim_new_bridge(p, n, 2, 0))) || 0;
      const out = {
        shaOk: digest === sha, bridge: emu || null,
        cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
        feedExport: typeof w.esp32sim_bridge_i2s_feed, takeExport: typeof w.esp32sim_bridge_i2s_take,
        feedRc: null, takeIdle: null,
      };
      if (emu) {
        const q = w.esp32sim_alloc(8);
        mem().set(new Uint8Array([0, 0, 0x10, 0, 0, 0, 0x20, 0]), q);
        if (typeof w.esp32sim_bridge_i2s_feed === 'function') out.feedRc = Number(w.esp32sim_bridge_i2s_feed(emu, 0, q, 8));
        w.esp32sim_free(q, 8);
        const cap = 256; const p2 = w.esp32sim_alloc(cap);
        if (typeof w.esp32sim_bridge_i2s_take === 'function') out.takeIdle = Number(w.esp32sim_bridge_i2s_take(emu, 0, p2, cap));
        w.esp32sim_free(p2, cap);
        try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
      }
      return out;
    }, PINNED_WASM_SHA256);
    console.log('I2SCHIP_S31_PROBE', JSON.stringify(r));
    expect(r.shaOk).toBe(true);
    expect(r.bridge).toBeTruthy();
    expect(r.cpuHz).toBe(320000000);
    expect(r.feedRc).toBe(2);
    expect(r.takeIdle).toBe(0);
  });
});
