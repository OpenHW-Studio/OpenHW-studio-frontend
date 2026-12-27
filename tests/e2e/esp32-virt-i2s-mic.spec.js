import { test, expect } from '@playwright/test';

// Hardware I2S RX microphone cells (classic/S3/C3/C6): a wired INMP441
// (or SPH0645 on S3) model implements the component-registry
// `onMicrophoneRequest` contract (@openhw/emulator mic logic.ts); the
// esp32sc runner polls it per tick and feeds interleaved stereo i16
// frames via its `i2sPcm` service into the engine RX port
// (`esp32sim_bridge_i2s_feed`, live in the f09555bf pin). The guest
// reads with the IDF5 std driver (GDMA-IN) and scans the received
// stream for the exact repeating word pattern the mic models emit
// when no live mic buffer is attached — the same frames the engine
// i2s_feed DMA-RX contract test asserts:
//   [0x1234,-2345], [0x5678,0x1111], [-30000,30000], [-1,1]
// The guest prints the matched 8-word window; this spec asserts that
// exact sequence, so a shifted/scaled/dropped stream fails here. This
// closes the bit-bang-only workaround cell in esp32-virt-audio.spec.js.
//
// Env: MIC_ONLY=inmp|sph  MIC_CHIP=classic|s3|c3|c6

const ONLY = process.env.MIC_ONLY || '';
const CHIP_ONLY = process.env.MIC_CHIP || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

// Exact pattern as decimal i16 sequence (guest prints its match).
const PATTERN = '4660,-2345,22136,4369,-30000,30000,-1,1'; // 0x1234,-2345,0x5678,0x1111,-30000,30000,-1,1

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
  // NOTE: no `static` inside loop() — arduino-cli's prototype generator
  // misparses it and the build fails (buf/shown are globals).
  'void loop(){size_t got=0;esp_err_t e=i2s_channel_read(rx,micBuf,sizeof(micBuf),&got,pdMS_TO_TICKS(2000));',
  'if(e!=ESP_OK||got==0){Serial.print("MIC_READ:");Serial.print(e==ESP_OK?1:0);Serial.print(":");Serial.println((int)got);delay(200);return;}',
  'int n=(int)(got/2);',
  'if(!micShown&&n>=8){micShown=1;Serial.print("MIC_FIRST8:");for(int i=0;i<8;i++){if(i)Serial.print(",");Serial.print((int)micBuf[i]);}Serial.println("");}',
  'for(int i=0;i+8<=n;i++){int ok=1;for(int k=0;k<8;k++){if(micBuf[i+k]!=PAT[k]){ok=0;break;}}',
  'if(ok){Serial.print("MIC_RX_OK:");for(int k=0;k<8;k++){if(k)Serial.print(",");Serial.print((int)micBuf[i+k]);}Serial.println("");delay(1000);return;}}',
  'Serial.print("MIC_NOMATCH:");Serial.println(n);delay(100);}',
].join('\n');

const INMP_CHIPS = [
  { key: 'classic', type: 'openhw-esp32', bck: 26, ws: 25, din: 21 },
  { key: 's3', type: 'openhw-esp32s3', bck: 12, ws: 13, din: 14 },
  { key: 'c3', type: 'openhw-esp32c3', bck: 4, ws: 5, din: 6 },
  { key: 'c6', type: 'openhw-esp32c6', bck: 6, ws: 7, din: 8 },
];

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('MIC_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

test.describe('virt I2S RX INMP441 hardware readback (classic/S3/C3/C6)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of pick(INMP_CHIPS)) {
    test(`INMP441 GDMA-IN exact pattern on ${c.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'inmp', 'MIC_ONLY filter');
      const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
        components: [
          { id: 'board', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'mic1', type: 'openhw-inmp441', attrs: {}, x: 450, y: 120 },
        ],
        wires: [
          { from: 'board:3V3', to: 'mic1:VDD' }, { from: 'board:GND', to: 'mic1:GND' },
          { from: 'board:GND', to: 'mic1:L/R' },
          { from: `board:${c.ws}`, to: 'mic1:WS' }, { from: `board:${c.bck}`, to: 'mic1:SCK' },
          { from: `board:${c.din}`, to: 'mic1:SD' },
        ],
        code: micCode(c.bck, c.ws, c.din),
      });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'MIC_RX_OK:', telemetryMode: 'detail',
      }));
      console.log('MIC_RX', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 900),
      }).slice(0, 1800));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const serial = String(verdict.serial || '');
      expect(serial).toContain('MIC_INIT:1');
      expect(serial).toContain('MIC_EN:1');
      // Exact word pattern: the whole 8-word window, in order.
      expect(serial).toContain(`MIC_RX_OK:${PATTERN}`);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});

test.describe('virt I2S RX SPH0645 hardware readback (S3)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('SPH0645 GDMA-IN exact pattern on openhw-esp32s3', async ({ page }) => {
    test.skip(ONLY && ONLY !== 'sph', 'MIC_ONLY filter');
    test.skip(CHIP_ONLY && CHIP_ONLY !== 's3', 'MIC_CHIP filter');
    const c = INMP_CHIPS[1];
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board', type: c.type, attrs: {}, x: 100, y: 100 },
        { id: 'mic1', type: 'openhw-sph0645', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'board:3V3', to: 'mic1:3V' }, { from: 'board:GND', to: 'mic1:GND' },
        { from: 'board:GND', to: 'mic1:SEL' },
        { from: `board:${c.ws}`, to: 'mic1:LRCL' }, { from: `board:${c.bck}`, to: 'mic1:BCLK' },
        { from: `board:${c.din}`, to: 'mic1:DOUT' },
      ],
      code: micCode(c.bck, c.ws, c.din),
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'MIC_RX_OK:', telemetryMode: 'detail',
    }));
    console.log('MIC_RX sph0645 s3', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: String(verdict.serial || '').slice(0, 900),
    }).slice(0, 1800));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain(`MIC_RX_OK:${PATTERN}`);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
