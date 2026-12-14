import { test, expect } from '@playwright/test';

// ESP32-S3 Camera (DVP) browser cell (FEATURES.md Camera row, S3
// column). Board attr camBoard:'waveshare-cam' selects the engine's
// Waveshare ESP32-S3-CAM-OV5640 board (OV5640 SCCB on I2C0 GPIO7/8 +
// LCD_CAM DVP, esp32s3/src/board/waveshare_cam.rs) and loads the
// runner's deterministic host still (kind 7, same makeCamStillPpm as
// the classic CAM cells). Pin map from the engine board docs
// (docs/boards.md waveshare-cam): D0-D7 = 45/47/48/46/42/40/39/21,
// PCLK 41, VSYNC 17, HREF 18, XCLK 38.
// Assertions are measured frame truth printed by the guest: driver
// init result, exact QQVGA RGB565 frame size, a wrapping byte sum and
// a non-zero byte count over the captured frame (a black/empty frame
// fails both). esp_camera is the real Arduino-ESP32 driver path.
const CODE = [
  '#include "esp_camera.h"',
  '#include "esp_system.h"',
  'void setup() {',
  '  Serial.begin(115200);',
  '  delay(200);',
  '  Serial.println("S3CAM_READY");',
  '  camera_config_t config;',
  '  config.ledc_channel = LEDC_CHANNEL_0;',
  '  config.ledc_timer = LEDC_TIMER_0;',
  '  config.pin_d0 = 45; config.pin_d1 = 47; config.pin_d2 = 48; config.pin_d3 = 46;',
  '  config.pin_d4 = 42; config.pin_d5 = 40; config.pin_d6 = 39; config.pin_d7 = 21;',
  '  config.pin_xclk = 38; config.pin_pclk = 41; config.pin_vsync = 17; config.pin_href = 18;',
  '  config.pin_sccb_sda = 8; config.pin_sccb_scl = 7;',
  '  config.pin_pwdn = -1; config.pin_reset = -1;',
  '  config.xclk_freq_hz = 20000000;',
  '  config.pixel_format = PIXFORMAT_RGB565;',
  '  config.frame_size = FRAMESIZE_QQVGA;',
  '  config.jpeg_quality = 12;',
  '  config.fb_count = 1;',
  '  config.fb_location = CAMERA_FB_IN_DRAM;',
  '  config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;',
  '  esp_err_t err = esp_camera_init(&config);',
  '  Serial.printf("CAM_INIT=%d\\n", (int)err);',
  '  if (err != ESP_OK) { Serial.println("S3CAM_RESULT=FAIL"); return; }',
  '  camera_fb_t *fb = NULL;',
  '  for (int attempt = 0; attempt < 40 && !fb; attempt++) {',
  '    fb = esp_camera_fb_get();',
  '    if (!fb) delay(200);',
  '  }',
  '  if (!fb) { Serial.println("CAM_FB=FAIL"); Serial.println("S3CAM_RESULT=FAIL"); return; }',
  '  Serial.printf("CAM_FB=%u %u %u\\n", (unsigned)fb->len, (unsigned)fb->width, (unsigned)fb->height);',
  '  uint32_t sum = 0; uint32_t nz = 0;',
  '  for (uint32_t i = 0; i < fb->len; i++) { sum += fb->buf[i]; if (fb->buf[i]) nz++; }',
  '  Serial.printf("CAM_SUM=%u\\n", (unsigned)sum);',
  '  Serial.printf("CAM_NZ=%u\\n", (unsigned)nz);',
  '  esp_camera_fb_return(fb);',
  '  Serial.println("S3CAM_RESULT=DONE");',
  '}',
  'void loop() { delay(5000); }',
].join('\n') + '\n';

test.describe('ESP32-S3 camera (DVP OV5640, waveshare-cam board)', () => {
  test.setTimeout(400000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('captures a QQVGA frame via OV5640 model', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    page.on('console', (msg) => {
      try {
        const t = msg.text();
        if (/camera still|Esp32ScRunner/i.test(t)) console.log('S3CAM_CONSOLE:', t.slice(0, 300));
      } catch { /* ignore */ }
    });
    page.on('pageerror', (err) => console.log('S3CAM_PAGEERROR:', String(err).slice(0, 400)));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      await page.waitForTimeout(2000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'board1', type: 'openhw-esp32s3', attrs: { camBoard: 'waveshare-cam' }, x: 100, y: 100 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 200000, selectTelemetry: [], serialNeedle: 'S3CAM_RESULT=', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('S3CAM verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('S3CAM serial:', (verdict.serial || '').slice(0, 900));
    const serial = verdict.serial || '';
    expect(serial).toContain('CAM_INIT=0');
    expect(serial).toContain('CAM_FB=38400 160 120');
    const nz = Number((serial.match(/CAM_NZ=(\d+)/) || [])[1]);
    const sum = Number((serial.match(/CAM_SUM=(\d+)/) || [])[1]);
    expect(Number.isFinite(nz) && nz > 1000).toBe(true);
    expect(Number.isFinite(sum) && sum > 0).toBe(true);
    expect(serial).toContain('S3CAM_RESULT=DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
