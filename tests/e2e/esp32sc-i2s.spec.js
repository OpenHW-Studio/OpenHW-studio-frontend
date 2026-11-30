import { test, expect } from '@playwright/test';

// esp32sim S3 I2S TX → host MAX98357. The guest uses IDF 5's `i2s_std`
// driver; the esp32sc runner drains `esp32sim_bridge_i2s_take` and feeds the
// captured PCM into `onI2SFrame` on the wired component. Host truth is the
// DAC model's `totalFrameCount`, not a serial-only claim.
const CODE = `#include <driver/i2s_std.h>
static i2s_chan_handle_t tx;
void setup(){Serial.begin(115200);Serial.println("I2S_READY");i2s_chan_config_t cc=I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0,I2S_ROLE_MASTER);esp_err_t e=i2s_new_channel(&cc,&tx,NULL);Serial.print("NEW:");Serial.println(e==ESP_OK?1:0);i2s_std_config_t sc={.clk_cfg=I2S_STD_CLK_DEFAULT_CONFIG(44100),.slot_cfg=I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT,I2S_SLOT_MODE_STEREO),.gpio_cfg={.mclk=I2S_GPIO_UNUSED,.bclk=(gpio_num_t)12,.ws=(gpio_num_t)13,.dout=(gpio_num_t)14,.din=I2S_GPIO_UNUSED}};e=i2s_channel_init_std_mode(tx,&sc);Serial.print("INIT:");Serial.println(e==ESP_OK?1:0);e=i2s_channel_enable(tx);Serial.print("EN:");Serial.println(e==ESP_OK?1:0);uint8_t pcm[64];for(int i=0;i<64;i++)pcm[i]=(i&1)?0x40:0x80;size_t w=0;for(int f=0;f<8;f++){e=i2s_channel_write(tx,pcm,sizeof(pcm),&w,1000);if(e!=ESP_OK)break;}Serial.print("W:");Serial.println((int)w);Serial.println("I2S_FRAMES_SENT");}
void loop(){delay(100);}
`;

async function setupPage(page) {
  await page.route('**/@vite/client', (route) => route.fulfill({
    status: 200, contentType: 'application/javascript',
    body: `export function createHotContext(){return {accept(){},dispose(){},invalidate(){},prune(){},on(){},off(){},send(){}}}\nexport function injectQuery(url){return url}\nexport function updateStyle(){}\nexport function removeStyle(){}`,
  }));
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

test.describe('esp32sim S3 I2S TX host frame', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('openhw-esp32s3 drives a MAX98357 frame count from guest I2S TX', async ({ page }) => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 's3', type: 'openhw-esp32s3', attrs: {}, x: 100, y: 100 },
        { id: 'dac1', type: 'openhw-max98357', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 's3:12', to: 'dac1:BCLK' },
        { from: 's3:13', to: 'dac1:LRC' },
        { from: 's3:14', to: 'dac1:DIN' },
        { from: 's3:3V3', to: 'dac1:VIN' },
        { from: 's3:GND', to: 'dac1:GND' },
      ],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 12000, serialNeedle: 'I2S_FRAMES_SENT', selectTelemetry: ['dac1'], telemetryMode: 'detail',
    }));
    console.log('S3I2S verdict', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      tail: String(verdict.serial || '').slice(-300),
      dac: (verdict.liveOop || {}).dac1,
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    const text = String(verdict.serial || '');
    expect(text).toContain('NEW:1');
    expect(text).toContain('INIT:1');
    expect(text).toContain('EN:1');
    expect(text).toContain('I2S_FRAMES_SENT');
    const st = (verdict.liveOop || {}).dac1 || {};
    expect(Number(st.totalFrameCount || 0)).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  for (const chip of [
    { key: 'c3', type: 'openhw-esp32c3' },
    { key: 'c6', type: 'openhw-esp32c6' },
  ]) {
    test.skip(`${chip.type} I2S host frame (no audio capture ABI)`, async () => {
      // Exact blocker: `Soc::audio()` returns an empty slice on C3
      // (`esp32c3/src/soc.rs:268`) and C6 (`esp32c6/src/soc.rs:245`), so
      // `esp32sim_bridge_i2s_take` cannot produce PCM on those chips.
      // The clone's `openhw-s3-i2s-take-evidence.json` proves the path on S3
      // only; this cell asserts nothing.
    });
  }
});
