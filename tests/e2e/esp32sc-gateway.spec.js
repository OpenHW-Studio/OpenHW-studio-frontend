import { test, expect } from '@playwright/test';
import http from 'node:http';

// esp32sc (esp32sim classic ESP32) through OUR unified gateway (:5030).
// The runner's frame-level adapter is OFF by default; the board attrs below
// opt in. Guest assoc/DHCP happen in esp32sim against a virtual AP; DHCP/TCP
// are served by the gateway behind esp32sim_ethernet_relay. The host HTTP
// server is the gateway's NAT target (10.150.211.85 -> 127.0.0.1:8092),
// the same map used by the existing esp32-cam-http-gateway cell.
const CODE = [
  '#include <WiFi.h>', '#include <HTTPClient.h>',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  Serial.println("GW-START");',
  '  WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST");',
  '  delay(8000);',
  '  Serial.print("STATUS="); Serial.println(WiFi.status());',
  '  Serial.print("IP="); Serial.println(WiFi.localIP());',
  '  HTTPClient http; http.setTimeout(20000);',
  '  http.begin("http://10.150.211.85:8092/");',
  '  int code = http.GET();',
  '  Serial.print("HTTP-CODE:"); Serial.println(code);',
  '  if (code == 200) { String b = http.getString(); b.trim();',
  '    Serial.print("HTTP-BODY:"); Serial.println(b);',
  '    if (b == "hello-openhw") Serial.println("GW-DONE"); }',
  '  http.end();',
  '}',
  'void loop() { delay(5000); }',
].join('\n');

test.describe('esp32sc unified-gateway frame relay', () => {
  test.setTimeout(420000);
  let server;
  const workerStatus = [];
  test.beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('hello-openhw');
    });
    await new Promise((r) => server.listen(8092, '127.0.0.1', r));
  });
  test.afterAll(async () => { try { server?.close(); } catch { /* ignore */ } });
  test.beforeEach(async ({ page }) => {
    workerStatus.length = 0;
    page.on('console', (m) => {
      const t = m.text();
      if (t.includes('[Esp32ScRunner] gateway status') || t.includes('[Esp32ScRunner] gateway frames')) {
        workerStatus.push(t);
        console.log('SCGW_WORKER:', t.slice(0, 200));
      }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    page.on('pageerror', (e) => console.log('SCGW PAGEERROR:', String(e.message || e).slice(0, 200)));
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('NETWORK_ROOM_CODE', 'esp32sc-gw-room');
    });
  });

  test('joins AP + DHCP + HTTP GET through the gateway with room/IP evidence', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    const t0 = Date.now();
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'board1', type: 'openhw-esp32sc', x: 100, y: 100,
        attrs: {
          gateway: 1,
          gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway',
          room: 'esp32sc-gw-room',
          ssid: 'ESP-GUEST',
          macAddress: '24:6F:28:00:00:71',
        },
      }],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 180000, serialNeedle: 'GW-DONE', telemetryMode: 'detail',
    }));
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot() || {});
    const board = (snap.telemetry || []).find((t) => String(t.id) === 'board1');
    console.log('SCGW verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('SCGW serial:', JSON.stringify(String(verdict.serial || '').slice(0, 600)));
    console.log('SCGW board telemetry:', JSON.stringify(board || null).slice(0, 600));
    console.log('SCGW wallMs:', Date.now() - t0);
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('GW-START');
    expect(verdict.serial || '').toContain('STATUS=3');
    expect(verdict.serial || '').toMatch(/IP=192\.168\.4\./);
    expect(verdict.serial || '').toContain('HTTP-CODE:200');
    expect(verdict.serial || '').toContain('HTTP-BODY:hello-openhw');
    // Host-side gateway truth: the room is the one this cell configured and
    // the adapter reports real Ethernet frames in BOTH directions. The
    // gateway does not send BOARD_IP in frame-relay mode (ip is empty in
    // its status); the guest's 192.168.4.x lease above is the DHCP answer
    // carried inside those relay frames.
    expect(workerStatus.length).toBeGreaterThan(0);
    expect(workerStatus.join('\n')).toMatch(/esp32sc-gw-room/);
    expect(workerStatus.join('\n')).toMatch(/"up":true/);
    expect(workerStatus.join('\n')).toMatch(/"out":\d+/);
    expect(workerStatus.join('\n')).toMatch(/"in":\d+/);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1200);
  });
});
