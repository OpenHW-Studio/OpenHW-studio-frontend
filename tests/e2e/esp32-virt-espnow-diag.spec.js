import { test, expect } from '@playwright/test';

// Diagnostic (not a flip cell): single-board ESP-NOW TX on S3/C3/C6 prints
// esp_now_init/send return codes. Discriminates guest-init failure vs
// relay failure for the two-board cells in esp32-virt-wifi-espnow.spec.js
// (CAM/classic PASS there; S3/C3/C6 RX never arrives).

const TX_DIAG = [
  '#include <WiFi.h>',
  '#include <esp_now.h>',
  'uint8_t bcast[] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};',
  'static int sent=0;',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  Serial.println("DIAG-START");',
  '  WiFi.mode(WIFI_STA);',
  '  esp_err_t ei = esp_now_init();',
  '  Serial.print("NowInit="); Serial.println((int)ei);',
  '  esp_now_peer_info_t p = {}; memcpy(p.peer_addr, bcast, 6); p.channel = 0; p.encrypt = false;',
  '  esp_err_t ea = esp_now_add_peer(&p);',
  '  Serial.print("NowAdd="); Serial.println((int)ea);',
  '}',
  'void loop() {',
  '  const char *msg = "PING-ESPNOW";',
  '  esp_err_t es = esp_now_send(bcast, (const uint8_t *)msg, 11);',
  '  if (sent < 5) { Serial.print("NowSend="); Serial.println((int)es); sent++; }',
  '  delay(1000);',
  '}',
].join('\n');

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
  await page.waitForTimeout(7000);
}

test.describe('espnow TX diagnostic single board (S3/C3/C6)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of [
    { key: 's3', type: 'openhw-esp32s3' },
    { key: 'c3', type: 'openhw-esp32c3' },
    { key: 'c6', type: 'openhw-esp32c6' },
  ]) {
    test(`TX init/send codes on ${chip.type}`, async ({ page }) => {
      const setup = await page.evaluate((type) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'esp1', type, x: 100, y: 100,
          attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', macAddress: '24:6F:28:12:00:09', room: 'virt-espnow-diag' },
        }],
        wires: [],
        code: [
          '#include <WiFi.h>',
          '#include <esp_now.h>',
          'uint8_t bcast[] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};',
          'static int sent=0;',
          'void setup() {',
          '  Serial.begin(115200); delay(1000);',
          '  Serial.println("DIAG-START");',
          '  WiFi.mode(WIFI_STA);',
          '  esp_err_t ei = esp_now_init();',
          '  Serial.print("NowInit="); Serial.println((int)ei);',
          '  esp_now_peer_info_t p = {}; memcpy(p.peer_addr, bcast, 6); p.channel = 0; p.encrypt = false;',
          '  esp_err_t ea = esp_now_add_peer(&p);',
          '  Serial.print("NowAdd="); Serial.println((int)ea);',
          '}',
          'void loop() {',
          '  const char *msg = "PING-ESPNOW";',
          '  esp_err_t es = esp_now_send(bcast, (const uint8_t *)msg, 11);',
          '  if (sent < 5) { Serial.print("NowSend="); Serial.println((int)es); sent++; }',
          '  delay(1000);',
          '}',
        ].join('\n'),
      }), chip.type);
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 45000, serialNeedle: 'NowSend=', telemetryMode: 'detail',
      }));
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      const tail = String(snap?.serialText || '').slice(-1500);
      console.log('ESPNOW_DIAG', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail,
      }));
      expect(verdict.ok).toBe(true);
      expect(tail).toContain('NowInit=0');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
