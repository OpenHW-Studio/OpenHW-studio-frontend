import { test, expect } from '@playwright/test';
import net from 'node:net';

const BLYNK_CODE = [
  '#define BLYNK_TEMPLATE_ID "TMPL000000"',
  '#define BLYNK_TEMPLATE_NAME "OpenHW"',
  '#define BLYNK_PRINT Serial',
  '#include <WiFi.h>',
  '#include <BlynkSimpleEsp32.h>',
  'char auth[] = "openhw-test-token-1234";',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST");',
  '  delay(8000);',
  '  Blynk.config(auth, "10.150.211.85", 8095);',
  '  bool ok = Blynk.connect(10000);',
  '  Serial.print("BLYNK-CONN="); Serial.println(ok ? 1 : 0);',
  '  if (ok) { Blynk.virtualWrite(V1, 77); Serial.println("BLYNK-DONE"); }',
  '}',
  'void loop() { Blynk.run(); delay(20); }',
].join('\n');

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

test.describe('Blynk IoT & ESP-NOW Mesh', () => {
  test.setTimeout(360000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
  });

  test('Blynk IoT connects and sends virtualWrite over gateway NAT', async ({ page }) => {
    let blynkFrames = 0;
    let sawToken = false;
    const srv = net.createServer((sock) => {
      sock.on('data', (buf) => {
        blynkFrames++;
        if (buf.toString('utf8').includes('openhw-test-token-1234')) sawToken = true;
        // Blynk protocol v0: RESPONSE (type=0, msgId=big-endian u16, status=200)
        if (blynkFrames === 1 && buf.length >= 3) {
          sock.write(Buffer.from([0, buf[1], buf[2], 0, 200]));
        }
      });
    });
    await new Promise((r) => srv.listen(8095, '127.0.0.1', r));
    try {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(7000);
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
      await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'esp1', type: 'openhw-esp32sc', x: 100, y: 100,
          attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'iot-blynk', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:06:01' },
        }],
        wires: [],
        code,
      }), BLYNK_CODE);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'BLYNK-DONE', telemetryMode: 'detail',
      }));
      console.log('BLYNK serial:', JSON.stringify(verdict.serial || ''), 'sawToken:', sawToken, 'frames:', blynkFrames);
      expect(verdict.serial || '').toContain('BLYNK-CONN=1');
      expect(sawToken).toBe(true);
      await page.evaluate(() => window.OpenHWE2E.stop());
    } finally {
      srv.close();
    }
  });

  test('ESP-NOW two-board broadcast A -> B via gateway hub', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', x: 100, y: 100, attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', macAddress: '24:6F:28:00:07:01', room: 'espnow-room' } },
        { id: 'esp2', type: 'openhw-esp32', x: 350, y: 100, attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', macAddress: '24:6F:28:00:07:02', room: 'espnow-room' } },
      ],
      wires: [],
      code: '//dual',
    }));
    await page.evaluate(({ tx, rx }) => window.OpenHWE2E.setupCircuitBoards({
      extra: { esp1: tx, esp2: rx },
    }), { tx: ESPNOW_TX, rx: ESPNOW_RX });
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'ESPNOW-RX:PING-ESPNOW', telemetryMode: 'detail',
    }));
    console.log('ESPNOW serial:', JSON.stringify(verdict.serial || ''));
    expect(verdict.serial || '').toContain('ESPNOW-RX:PING-ESPNOW');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP-NOW two-board broadcast A -> B via gateway hub (openhw-esp32sc)', async ({ page }) => {
    page.on('console', (msg) => {
      const t = msg.text();
      if (t.includes('Esp32ScRunner') || t.includes('ESPNOW') || t.includes('Error') || t.includes('error')) {
        console.log('[PAGE]', t);
      }
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', x: 100, y: 100, attrs: { gateway: '1', room: 'espnow-sc-room' } },
        { id: 'esp2', type: 'openhw-esp32sc', x: 350, y: 100, attrs: { gateway: '1', room: 'espnow-sc-room' } },
      ],
      wires: [],
      code: '//dual',
    }));
    await page.evaluate(({ tx, rx }) => window.OpenHWE2E.setupCircuitBoards({
      extra: { esp1: tx, esp2: rx },
    }), { tx: ESPNOW_TX, rx: ESPNOW_RX });
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'ESPNOW-RX:PING-ESPNOW', telemetryMode: 'detail',
    }));
    console.log('ESPNOW-SC serial:', JSON.stringify(verdict.serial || ''));
    expect(verdict.serial || '').toContain('ESPNOW-RX:PING-ESPNOW');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

