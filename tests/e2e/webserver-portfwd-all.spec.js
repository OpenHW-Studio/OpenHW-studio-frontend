import { test, expect } from '@playwright/test';

function makePicoWebCode(tag) {
  return [
    '#include <WiFi.h>',
    '#include <WebServer.h>',
    'WebServer server(80);',
    'void handleRoot() {',
    `  server.send(200, "text/html", "<h1>Hello from OpenHW ${tag}</h1>");`,
    '}',
    'void setup() {',
    '  Serial1.begin(115200); delay(1000);',
    '  Serial1.println("WEB-START");',
    '  WiFi.begin("Pico-emuNet", "testpassword");',
    '  delay(8000);',
    '  Serial1.print("WEB-STATUS="); Serial1.println(WiFi.status());',
    '  Serial1.print("WEB-IP="); Serial1.println(WiFi.localIP());',
    '  server.on("/", handleRoot);',
    '  server.begin();',
    '  Serial1.println("WEB-READY");',
    '}',
    'void loop() { server.handleClient(); delay(5); }',
  ].join('\n');
}

function makeEspWebCode(tag) {
  return [
    '#include <WiFi.h>',
    '#include <WebServer.h>',
    'WebServer server(80);',
    'void handleRoot() {',
    `  server.send(200, "text/html", "<h1>Hello from OpenHW ${tag}</h1>");`,
    '}',
    'void setup() {',
    '  Serial.begin(115200); delay(1000);',
    '  Serial.println("WEB-START");',
    '  WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST");',
    '  delay(8000);',
    '  Serial.print("WEB-STATUS="); Serial.println(WiFi.status());',
    '  Serial.print("WEB-IP="); Serial.println(WiFi.localIP());',
    '  server.on("/", handleRoot);',
    '  server.begin();',
    '  Serial.println("WEB-READY");',
    '}',
    'void loop() { server.handleClient(); delay(5); }',
  ].join('\n');
}

const BOARDS = [
  {
    type: 'openhw-pico-2-w',
    attrs: { macAddress: '28:CD:C1:11:33:01' },
    statusPort: 5099,
    code: makePicoWebCode('openhw-pico-2-w'),
  },
  {
    type: 'openhw-esp32sc',
    attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'web-esp32sc', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:03:01' },
    statusPort: 5030,
    code: makeEspWebCode('openhw-esp32sc'),
  },
  {
    type: 'openhw-esp32s3',
    attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'web-esp32s3', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:03:02' },
    statusPort: 5030,
    code: makeEspWebCode('openhw-esp32s3'),
  },
  {
    type: 'openhw-esp32c3',
    attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'web-esp32c3', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:03:03' },
    statusPort: 5030,
    code: makeEspWebCode('openhw-esp32c3'),
  },
  {
    type: 'openhw-esp32c6',
    attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'web-esp32c6', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:03:04' },
    statusPort: 5030,
    code: makeEspWebCode('openhw-esp32c6'),
  },
];

test.describe('WebServer host port forwarding across Pico 2 W and ESP32 variants', () => {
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

  for (const b of BOARDS) {
    test(`${b.type} WebServer(:80) reachable via gateway host port forwarding`, async ({ page }) => {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(6000);
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
      const setup = await page.evaluate(({ b }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type: b.type, x: 100, y: 100, attrs: b.attrs }],
        wires: [],
        code: b.code,
      }), { b });
      expect(setup.ok).toBe(true);

      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 180000, serialNeedle: 'WEB-READY', telemetryMode: 'detail',
      }));
      console.log(`${b.type} serial:`, JSON.stringify(String(verdict.serial || '').slice(0, 500)));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);

      const ipMatch = String(verdict.serial || '').match(/WEB-IP=(192\.168\.4\.\d+)/);
      expect(ipMatch).not.toBeNull();
      const guestIp = ipMatch[1];

      const statusRes = await fetch(`http://127.0.0.1:${b.statusPort}/api/status`);
      expect(statusRes.ok).toBe(true);
      const statusJson = await statusRes.json();
      const lease = (statusJson.globalLeases || statusJson.leases || []).find((l) => l.ip === guestIp);
      console.log(`${b.type} lease:`, JSON.stringify(lease));
      expect(lease).toBeTruthy();
      expect(lease.fwdPort).toBeGreaterThan(0);

      const fwdRes = await fetch(`http://127.0.0.1:${lease.fwdPort}/`);
      expect(fwdRes.status).toBe(200);
      const html = await fwdRes.text();
      console.log(`${b.type} forwarded HTML:`, html);
      expect(html).toContain(`Hello from OpenHW ${b.type}`);

      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1000);
    });
  }
});

