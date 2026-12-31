import { test, expect } from '@playwright/test';

// Virtual-component cells for the ⏳ RMT rows (FEATURES.md).
// RMT TX → NeoPixel replay: Adafruit_NeoPixel sketch (sweep neopixel-rmt
// recipe, classic-green) re-pinned per chip; the engine captures decoded
// WS2812 bits (bridge_rmt_take) and the runner replays them onto DIN, so
// ring/matrix activePixels is host truth.
// RMT RX: guest IDF5 rmt_rx channel on the IR receiver OUT pin; the host
// ir-receiver model emits a POWER NEC burst (ir-send event, sweep
// ir-receiver recipe) through the pin path and the guest RMT peripheral
// itself decodes symbols — asserted counts/durations are measured from
// the guest's symbol printout plus the receiver model's lastButton.
//
// Env: VIRT_ONLY=tx|rx  VIRT_CHIP=s3|c3|c6|cam|esp32

const ONLY = process.env.VIRT_ONLY || '';
const CHIP_ONLY = process.env.VIRT_CHIP || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

const TX_CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', ring: 16, mat: 17 },
  { key: 'c3', type: 'openhw-esp32c3', ring: 10, mat: 11 },
  { key: 'c6', type: 'openhw-esp32c6', ring: 8, mat: 9 },
  { key: 'cam', type: 'openhw-esp32-cam', ring: 12, mat: 13 },
];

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

const RX_CHIPS = [
  { key: 'esp32', type: 'openhw-esp32', pin: 16 },
  { key: 's3', type: 'openhw-esp32s3', pin: 16 },
  { key: 'c3', type: 'openhw-esp32c3', pin: 10 },
  { key: 'c6', type: 'openhw-esp32c6', pin: 8 },
  { key: 'cam', type: 'openhw-esp32-cam', pin: 12 },
];

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

test.describe('virt RMT TX NeoPixel replay (S3/C3/C6/CAM)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of pick(TX_CHIPS)) {
    test(`NeoPixel ring+matrix latch via RMT on ${c.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'tx', 'VIRT_ONLY filter');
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
      console.log('VIRT_RMT_TX', c.key, JSON.stringify({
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
});

test.describe('virt RMT RX IR decode (ESP32/S3/C3/C6/CAM)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of pick(RX_CHIPS)) {
    test(`RMT RX decodes host IR burst on ${c.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'rx', 'VIRT_ONLY filter');
      // The callback sketch below is the operative one: on_recv_done prints
      // the symbol count and first durations from inside the RX callback.
      // IDF5 driver is two-phase: rmt_enable() only arms the FSM + IRQ;
      // reception (RX_EN, idle threshold) starts at rmt_receive(). Without
      // it the channel never samples (verified against esp-idf v5.5.4
      // rmt_rx.c: rmt_rx_enable vs rmt_receive). Re-arming nuances that
      // matter in-browser (all verified live 2026-12-14):
      //  - loop() must re-arm promptly after each idle-threshold finish
      //    (FSM returns to ENABLE in the done ISR; rxDone flag set there):
      //    a delay(50) re-arm loop is armed only ~17% of the time and a
      //    67 ms NEC burst falls in the gaps.
      //  - calling rmt_receive() while RUNNING floods UART with
      //    "channel not in enable state" errors and starves emulated time.
      //  - idle finishes with no signal complete with num_symbols==0;
      //    printing those makes the first RMT_SYMS match 0 (the needle
      //    regex takes the first) — print only real receptions.
      // NOTE: no `static` inside loop() — arduino-cli's prototype
      // generator misparses it ('loop declared static') and the build fails.
      const code = [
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
      const cfg = {
        components: [
          { id: 'board', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'ir1', type: 'openhw-ir-receiver', attrs: {}, x: 420, y: 120 },
        ],
        wires: [
          { from: 'board:3V3', to: 'ir1:VCC' }, { from: 'board:GND', to: 'ir1:GND' }, { from: `board:${c.pin}`, to: 'ir1:OUT' },
        ],
        code,
      };
      const setup = await page.evaluate((cc) => window.OpenHWE2E.setupCircuit(cc), cfg);
      expect(setup.ok).toBe(true);
      // ir-send events ride run() opts (catalog-sweep pattern), not setup cfg.
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 45000, selectTelemetry: ['ir1'], serialNeedle: 'RMT_SYMS:', telemetryMode: 'detail',
        events: [{ compId: 'ir1', event: { type: 'ir-send', button: 'POWER' }, afterMs: 8000 }],
      }));
      console.log('VIRT_RMT_RX', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 700),
        ir: stateOf(verdict, 'ir1'),
      }).slice(0, 1400));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const n = Number((verdict.serial || '').match(/RMT_SYMS:(\d+)/)?.[1]);
      expect(n).toBeGreaterThan(10);
      expect(String(stateOf(verdict, 'ir1').lastButton || '').toUpperCase()).toBe('POWER');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
