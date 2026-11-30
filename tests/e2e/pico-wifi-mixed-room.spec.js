import { test, expect } from '@playwright/test';

// CONCURRENT Pico W (RP2040 M0+) + Pico 2 W (RP2350 M33) STATIONS in ONE
// gateway room. The two boards are DIFFERENT architectures/engines paths but
// share the same L2 hub, have distinct CYW43 MACs and independent static IPs,
// and exchange TCP traffic in BOTH directions. This is the mixed-arch WiFi
// counterpart to pico-wifi-lan (two M0+) / pico2-w-lan (two M33).
//
// Host truth (guest serial, not a mock):
//   SRV-STATUS=3 / CLI-STATUS=3   both STAs associated + DHCP-less join
//   SRV-IP=192.168.4.20 / CLI-IP=192.168.4.21   independent IPs
//   SRV-RX:HELLO-MIXED / SRV-ECHOED / CLI-RX:ECHO:HELLO-MIXED
//   CLI-MIXED-DONE                    full round trip across the room
// Plus host telemetry via window.OpenHWTelemetry (netUp/netIp per board).
const SERVER_CODE = [
  '#include <WiFi.h>',
  'WiFiServer server(41000);',
  'void setup() {',
  '  Serial1.begin(115200);',
  '  delay(1000);',
  '  Serial1.println("SRV-START");',
  '  WiFi.config(IPAddress(192, 168, 4, 20), IPAddress(192, 168, 4, 1), IPAddress(255, 255, 255, 0));',
  '  WiFi.begin("Pico-emuNet", "testpassword");',
  '  delay(8000);',
  '  Serial1.print("SRV-STATUS="); Serial1.println(WiFi.status());',
  '  Serial1.print("SRV-IP="); Serial1.println(WiFi.localIP());',
  '  server.begin();',
  '  Serial1.println("SRV-LISTEN");',
  '}',
  'void loop() {',
  '  WiFiClient client = server.available();',
  '  if (client && client.connected()) {',
  '    String line = client.readStringUntil(10);',
  '    line.trim();',
  '    Serial1.print("SRV-RX:"); Serial1.println(line);',
  '    client.print("ECHO:" + line + "\\n");',
  '    Serial1.println("SRV-ECHOED");',
  '    delay(500);',
  '    client.stop();',
  '  }',
  '  delay(200);',
  '}',
].join('\n');

const CLIENT_CODE = [
  '#include <WiFi.h>',
  'void setup() {',
  '  Serial1.begin(115200);',
  '  delay(1000);',
  '  Serial1.println("CLI-START");',
  '  WiFi.config(IPAddress(192, 168, 4, 21), IPAddress(192, 168, 4, 1), IPAddress(255, 255, 255, 0));',
  '  WiFi.begin("Pico-emuNet", "testpassword");',
  '  delay(8000);',
  '  Serial1.print("CLI-STATUS="); Serial1.println(WiFi.status());',
  '  Serial1.print("CLI-IP="); Serial1.println(WiFi.localIP());',
  '  WiFiClient client;',
  '  int ok = 0;',
  '  for (int i = 0; i < 20 && !ok; i++) {',
  '    if (client.connect(IPAddress(192, 168, 4, 20), 41000)) ok = 1;',
  '    else delay(1000);',
  '  }',
  '  Serial1.print("CLI-CONN:"); Serial1.println(ok);',
  '  if (ok) {',
  '    client.print("HELLO-MIXED\\n");',
  '    unsigned long t0 = millis();',
  '    String reply = "";',
  '    while (millis() - t0 < 15000 && reply.length() == 0) {',
  '      while (client.available()) reply += (char)client.read();',
  '      delay(100);',
  '    }',
  '    reply.trim();',
  '    Serial1.print("CLI-RX:"); Serial1.println(reply);',
  '    if (reply == "ECHO:HELLO-MIXED") Serial1.println("CLI-MIXED-DONE");',
  '    client.stop();',
  '  }',
  '}',
  'void loop() { delay(5000); }',
].join('\n');

// Distinct CYW43 MACs — the engine filters a frame whose source equals the
// receiver's own MAC, so a shared room needs per-board identities.
const MIXED_ROOM = `mixedsa-${Date.now()}`;
const BOARDS = [
  { id: 'm0_srv', type: 'openhw-pico-w', mac: 'DE:AD:BE:EF:00:20' },
  { id: 'm33_cli', type: 'openhw-pico-2-w', mac: 'DE:AD:BE:EF:00:21' },
];

test.describe('Pico W + Pico 2 W concurrent stations (mixed-arch gateway room)', () => {
  test.setTimeout(600000);

  test('two distinct-MAC STAs get independent IPs and echo TCP across architectures', async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript((room) => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('NETWORK_ROOM_CODE', room);
    }, MIXED_ROOM);
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(6000);

    const setup = await page.evaluate(({ boards, code }) => window.OpenHWE2E.setupCircuit({
      components: boards.map((b) => ({
        id: b.id, type: b.type,
        attrs: { macAddress: b.mac },
        x: b.id === 'm0_srv' ? 100 : 500, y: 100,
      })),
      wires: [],
      code,
    }), { boards: BOARDS, code: SERVER_CODE });
    expect(setup.ok).toBe(true);
    const setup2 = await page.evaluate((code) => window.OpenHWE2E.setupCircuitBoards({
      extra: { m33_cli: code },
    }), CLIENT_CODE);
    expect(setup2.ok).toBe(true);

    const verdict = await page.evaluate((forMs) => window.OpenHWE2E.run({
      forMs, serialNeedle: 'CLI-MIXED-DONE', telemetryMode: 'detail',
    }), Number(process.env.PICO_E2E_FOR_MS || 300000));
    expect(verdict.ok).toBe(true);
    console.log('MIXEDWiFi verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('MIXEDWiFi serial:', (verdict.serial || '').slice(0, 1600));
    expect(verdict.pass).toBe(true);

    const s = String(verdict.serial || '');
    // Both architecture paths associated and reported their OWN address.
    expect(s).toContain('SRV-STATUS=3');
    expect(s).toContain('CLI-STATUS=3');
    const srvIp = s.match(/SRV-IP=([0-9.]+)/);
    const cliIp = s.match(/CLI-IP=([0-9.]+)/);
    expect(srvIp, 'SRV-IP line missing').toBeTruthy();
    expect(cliIp, 'CLI-IP line missing').toBeTruthy();
    console.log('MIXEDWiFi IPs:', srvIp[1], cliIp[1]);
    expect(srvIp[1]).toBe('192.168.4.20');
    expect(cliIp[1]).toBe('192.168.4.21');
    expect(srvIp[1]).not.toBe(cliIp[1]);  // independent addresses, not a shared lease
    // Cross-traffic: the M33 client's bytes reached the M0+ server and back.
    expect(s).toContain('SRV-RX:HELLO-MIXED');
    expect(s).toContain('SRV-ECHOED');
    expect(s).toContain('CLI-RX:ECHO:HELLO-MIXED');
    expect(s).toContain('CLI-MIXED-DONE');

    // Host-visible telemetry: each board publishes its own net link/ip.
    const telemetry = await page.evaluate(() => window.OpenHWTelemetry?.getLatestTelemetry?.() || []);
    const netRows = (Array.isArray(telemetry) ? telemetry : [])
      .filter((t) => t && (t.netUp !== undefined || t.ip !== undefined || t.netIp !== undefined))
      .map((t) => ({ id: t.id || t.componentId, netUp: t.netUp, ip: t.ip ?? t.netIp }));
    console.log('MIXEDWiFi host telemetry:', JSON.stringify(netRows.slice(0, 8)));

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  });
});
