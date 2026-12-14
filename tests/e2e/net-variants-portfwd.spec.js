import { test, expect } from '@playwright/test';
import http from 'node:http';

const ESP32_NET_CODE = [
  '#include <WiFi.h>',
  '#include <HTTPClient.h>',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  Serial.println("NET-START");',
  '  WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST");',
  '  delay(8000);',
  '  Serial.print("STATUS="); Serial.println(WiFi.status());',
  '  Serial.print("IP="); Serial.println(WiFi.localIP());',
  '  IPAddress resolved;',
  '  int dnsOk = WiFi.hostByName("example.com", resolved);',
  '  Serial.print("DNS-OK="); Serial.print(dnsOk); Serial.print(" DNS-IP="); Serial.println(resolved);',
  '  HTTPClient http; http.setTimeout(20000);',
  '  http.begin("http://10.150.211.85:8092/");',
  '  int code = http.GET();',
  '  Serial.print("HTTP-CODE:"); Serial.println(code);',
  '  if (code == 200) { String b = http.getString(); b.trim();',
  '    Serial.print("HTTP-BODY:"); Serial.println(b);',
  '    if (b == "hello-openhw") Serial.println("NET-DONE"); }',
  '  http.end();',
  '}',
  'void loop() { delay(5000); }',
].join('\n');

const PICO_WEBSERVER_CODE = [
  '#include <WiFi.h>',
  '#include <WebServer.h>',
  'WebServer server(80);',
  'void handleRoot() {',
  '  server.send(200, "text/html", "<h1>Hello from OpenHW Pico W</h1>");',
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

test.describe('ESP32 variants WiFi+DNS+HTTP and Pico W host port forwarding', () => {
  test.setTimeout(420000);
  let server;

  test.beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('hello-openhw');
    });
    await new Promise((r) => server.listen(8092, '127.0.0.1', r));
  });

  test.afterAll(async () => {
    try { server?.close(); } catch { /* ignore */ }
  });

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

  for (const chip of [
    { type: 'openhw-esp32s3', mac: '24:6F:28:00:01:01' },
    { type: 'openhw-esp32c3', mac: '24:6F:28:00:01:02' },
    { type: 'openhw-esp32c6', mac: '24:6F:28:00:01:03' },
  ]) {
    test(`${chip.type} WiFi STA + DHCP + DNS + HTTP GET via gateway`, async ({ page }) => {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(6000);
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
      const setup = await page.evaluate(({ code, chip }) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'board1', type: chip.type, x: 100, y: 100,
          attrs: {
            gateway: 1,
            gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway',
            room: `room-${chip.type}`,
            ssid: 'ESP-GUEST',
            macAddress: chip.mac,
          },
        }],
        wires: [],
        code,
      }), { code: ESP32_NET_CODE, chip });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 180000, serialNeedle: 'NET-DONE', telemetryMode: 'detail',
      }));
      console.log(`${chip.type} serial:`, JSON.stringify(String(verdict.serial || '').slice(0, 600)));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('STATUS=3');
      expect(verdict.serial || '').toMatch(/IP=192\.168\.4\./);
      expect(verdict.serial || '').toContain('DNS-OK=1');
      expect(verdict.serial || '').toContain('HTTP-CODE:200');
      expect(verdict.serial || '').toContain('HTTP-BODY:hello-openhw');
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1000);
    });
  }

  test('Pico W WebServer on :80 reachable via gateway host port forwarding', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(6000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'pico1', type: 'openhw-pico-w', x: 100, y: 100, attrs: {},
      }],
      wires: [],
      code,
    }), PICO_WEBSERVER_CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 150000, serialNeedle: 'WEB-READY', telemetryMode: 'detail',
    }));
    console.log('PICOWEB serial:', JSON.stringify(String(verdict.serial || '').slice(0, 500)));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    const ipMatch = String(verdict.serial || '').match(/WEB-IP=(192\.168\.4\.\d+)/);
    expect(ipMatch).not.toBeNull();
    const guestIp = ipMatch[1];

    // Query gateway :5099 /api/status for the port-forward mapping -> guestIp:80
    const statusRes = await fetch('http://127.0.0.1:5099/api/status');
    expect(statusRes.ok).toBe(true);
    const statusJson = await statusRes.json();
    const lease = (statusJson.globalLeases || statusJson.leases || []).find((l) => l.ip === guestIp);
    console.log('PICOWEB lease:', JSON.stringify(lease));
    expect(lease).toBeTruthy();
    expect(lease.fwdPort).toBeGreaterThan(0);

    // Hit the forwarded host URL -> guest WebServer on :80
    const fwdRes = await fetch(`http://127.0.0.1:${lease.fwdPort}/`);
    expect(fwdRes.status).toBe(200);
    const html = await fwdRes.text();
    console.log('PICOWEB forwarded host response:', html);
    expect(html).toContain('Hello from OpenHW Pico W');

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1000);
  });
});

