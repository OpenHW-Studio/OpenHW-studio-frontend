import { test, expect } from '@playwright/test';

// Virtual-component cells for the ⏳ Wi-Fi / ESP-NOW rows (FEATURES.md):
// same gateway sketch as the green classic cell (esp32-wifi-gateway.spec.js)
// and the two-board ESP-NOW broadcast (esp32-espnow-blynk.spec.js) re-pinned
// per chip. Verdict = guest serial needles with measured values
// (SCAN n, STATUS, DHCP IP / ESPNOW-RX payload) through the unified gateway
// :5030 — no assertion weakened vs the classic cells.
//
// Sweep-D1 (2026-12-15, pin 2c2f2aa2): adds the C5 row to both tables.
// C5 backend compiles probed clean first (esp32:esp32:esp32c5, core
// 3.3.10): WiFi sketch and ESP-NOW TX sketch both status 200 with
// bin+elf artifacts. C5 has Wi-Fi (5 GHz) + BLE 5, no BT-Classic.
// Env: VIRT_ONLY=wifi|espnow  VIRT_CHIP=s3|c3|c6|c5|cam

const GW = 'ws://127.0.0.1:5030/api/network-gateway';
const ONLY = process.env.VIRT_ONLY || '';
const CHIP_ONLY = process.env.VIRT_CHIP || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

const WIFI_CODE = '#include <WiFi.h>\nvoid setup(){Serial.begin(115200);delay(1000);Serial.println("ESP-WIFI-START");WiFi.mode(WIFI_STA);WiFi.disconnect();delay(200);int n=WiFi.scanNetworks();Serial.print("SCAN n=");Serial.println(n);WiFi.begin("ESP-GUEST");delay(8000);Serial.print("STATUS=");Serial.println(WiFi.status());Serial.print("IP=");Serial.println(WiFi.localIP());Serial.println("ESP-WIFI-DONE");}\nvoid loop(){delay(5000);}\n';

const WIFI_CHIPS = [
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6' },
  { key: 'c5', type: 'openhw-esp32c5' },
];

const ESPNOW_TX = [
  '#include <WiFi.h>',
  '#include <esp_now.h>',
  'uint8_t bcast[] = {0xFF,0xFF,0xFF,0xFF,0xFF,0xFF};',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  WiFi.mode(WIFI_STA);',
  '  if (esp_now_init() == ESP_OK) {',
  '    esp_now_peer_info_t p = {}; memcpy(p.peer_addr, bcast, 6); p.channel = 0; p.encrypt = false;',
  '    esp_now_add_peer(&p);',
  '    Serial.println("ESPNOW-TX-READY");',
  '  }',
  '}',
  'void loop() { const char *msg = "PING-ESPNOW"; esp_now_send(bcast, (const uint8_t *)msg, 11); delay(1000); }',
].join('\n');

const ESPNOW_RX = [
  '#include <WiFi.h>',
  '#include <esp_now.h>',
  'void onRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {',
  '  String s; for (int i = 0; i < len; i++) s += (char)data[i];',
  '  Serial.print("ESPNOW-RX:"); Serial.println(s);',
  '}',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  WiFi.mode(WIFI_STA);',
  '  if (esp_now_init() == ESP_OK) {',
  '    esp_now_register_recv_cb(onRecv);',
  '    Serial.println("ESPNOW-RX-READY");',
  '  }',
  '}',
  'void loop() { delay(200); }',
].join('\n');

const ESPNOW_CHIPS = [
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6' },
  { key: 'c5', type: 'openhw-esp32c5' },
  { key: 'cam', type: 'openhw-esp32-cam' },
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
  // Settle like the green classic dual-board cells (esp32-espnow-blynk
  // waits 7 s): with only 3 s the multi-board run races page init and
  // both boards boot the placeholder sketch (zero serial).
  await page.waitForTimeout(7000);
}

test.describe('virt Wi-Fi gateway scan+join (S3/C3/C6/C5)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of pick(WIFI_CHIPS)) {
    test(`WiFi scan+join+DHCP on ${chip.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'wifi', 'VIRT_ONLY filter');
      const setup = await page.evaluate((type) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'esp1', type, x: 100, y: 100,
          attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'virt-wifi-' + type, macAddress: '24:6F:28:11:00:01' },
        }],
        wires: [],
        code: '#include <WiFi.h>\nvoid setup(){Serial.begin(115200);delay(1000);Serial.println("ESP-WIFI-START");WiFi.mode(WIFI_STA);WiFi.disconnect();delay(200);int n=WiFi.scanNetworks();Serial.print("SCAN n=");Serial.println(n);WiFi.begin("ESP-GUEST");delay(8000);Serial.print("STATUS=");Serial.println(WiFi.status());Serial.print("IP=");Serial.println(WiFi.localIP());Serial.println("ESP-WIFI-DONE");}\nvoid loop(){delay(5000);}\n',
      }), chip.type);
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, serialNeedle: 'ESP-WIFI-DONE', telemetryMode: 'detail',
      }));
      console.log('VIRT_WIFI', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 500),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const scanN = Number((verdict.serial || '').match(/SCAN n=(-?\d+)/)?.[1]);
      expect(scanN).toBeGreaterThanOrEqual(1);
      expect(verdict.serial || '').toContain('STATUS=3');
      expect(verdict.serial || '').toMatch(/IP=192\.168\.4\.\d+/);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});

test.describe('virt ESP-NOW two-board broadcast (S3/C3/C6/C5/CAM)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of pick(ESPNOW_CHIPS)) {
    test(`ESP-NOW A->B on ${chip.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'espnow', 'VIRT_ONLY filter');
      const setup = await page.evaluate((type) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'esp1', type, x: 100, y: 100, attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', macAddress: '24:6F:28:12:00:01', room: 'virt-espnow-' + type } },
          { id: 'esp2', type, x: 380, y: 100, attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', macAddress: '24:6F:28:12:00:02', room: 'virt-espnow-' + type } },
        ],
        wires: [],
        code: '//dual',
      }), chip.type);
      expect(setup.ok).toBe(true);
      await page.evaluate(({ tx, rx }) => window.OpenHWE2E.setupCircuitBoards({
        extra: { esp1: tx, esp2: rx },
      }), { tx: ESPNOW_TX, rx: ESPNOW_RX });
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, serialNeedle: 'ESPNOW-RX:PING-ESPNOW', telemetryMode: 'detail',
      }));
      console.log('VIRT_ESPNOW', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 500),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('ESPNOW-RX:PING-ESPNOW');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
