import { test, expect } from '@playwright/test';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';

const HTTP_POST_CODE = [
  '#include <WiFi.h>',
  '#include <HTTPClient.h>',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST");',
  '  delay(8000);',
  '  HTTPClient http; http.setTimeout(15000);',
  '  http.begin("http://10.150.211.85:8092/post");',
  '  http.addHeader("Content-Type", "application/json");',
  '  int code = http.POST("{\\"sensor\\":42}");',
  '  Serial.print("POST-CODE:"); Serial.println(code);',
  '  if (code == 200) {',
  '    Serial.print("POST-RESP:"); Serial.println(http.getString());',
  '    Serial.println("POST-DONE");',
  '  }',
  '  http.end();',
  '}',
  'void loop() { delay(5000); }',
].join('\n');

const WEBSERVER_LED_CODE = [
  '#include <WiFi.h>',
  '#include <WebServer.h>',
  'WebServer server(80);',
  'void handleLed() {',
  '  String s = server.arg("state");',
  '  digitalWrite(2, s == "1" ? HIGH : LOW);',
  '  server.send(200, "text/plain", s == "1" ? "LED_ON" : "LED_OFF");',
  '}',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  pinMode(2, OUTPUT); digitalWrite(2, LOW);',
  '  WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST");',
  '  delay(8000);',
  '  Serial.print("WEB-IP="); Serial.println(WiFi.localIP());',
  '  server.on("/led", handleLed);',
  '  server.begin();',
  '  Serial.println("WEB-CTRL-READY");',
  '}',
  'void loop() { server.handleClient(); delay(5); }',
].join('\n');

const MQTT_CODE = [
  '#include <WiFi.h>',
  '#include <PubSubClient.h>',
  'WiFiClient espClient;',
  'PubSubClient client(espClient);',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST");',
  '  delay(8000);',
  '  client.setServer("10.150.211.85", 1883);',
  '  if (client.connect("openhw-esp32sc")) {',
  '    bool ok = client.publish("openhw/test", "hello-mqtt");',
  '    Serial.print("MQTT-PUB="); Serial.println(ok ? 1 : 0);',
  '    Serial.println("MQTT-DONE");',
  '  } else {',
  '    Serial.print("MQTT-FAIL="); Serial.println(client.state());',
  '  }',
  '}',
  'void loop() { client.loop(); delay(50); }',
].join('\n');

const WS_CODE = [
  '#include <WiFi.h>',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  WiFi.mode(WIFI_STA); WiFi.begin("ESP-GUEST");',
  '  delay(8000);',
  '  WiFiClient c;',
  '  if (c.connect("10.150.211.85", 8094)) {',
  '    c.print("GET /ws HTTP/1.1\\r\\nHost: 10.150.211.85:8094\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n");',
  '    delay(500);',
  '    String resp = "";',
  '    unsigned long t0 = millis();',
  '    while (millis() - t0 < 5000) { while (c.available()) resp += (char)c.read(); if (resp.indexOf("WS-HELLO") >= 0) break; delay(20); }',
  '    Serial.print("WS-RESP:"); Serial.println(resp);',
  '    if (resp.indexOf("101 Switching Protocols") >= 0 && resp.indexOf("WS-HELLO") >= 0) Serial.println("WS-DONE");',
  '  }',
  '}',
  'void loop() { delay(500); }',
].join('\n');

test.describe('ESP32sc IoT Protocols (HTTP POST, WebServer Control, MQTT, WebSocket)', () => {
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

  test('HTTP POST through gateway NAT', async ({ page }) => {
    let receivedBody = '';
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        receivedBody = body;
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('post-ok:' + body);
      });
    });
    await new Promise((r) => srv.listen(8092, '127.0.0.1', r));
    try {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(7000);
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
      await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'esp1', type: 'openhw-esp32sc', x: 100, y: 100,
          attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'iot-post', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:05:01' },
        }],
        wires: [],
        code,
      }), HTTP_POST_CODE);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'POST-DONE', telemetryMode: 'detail',
      }));
      console.log('HTTP_POST body:', receivedBody, 'serial:', JSON.stringify(verdict.serial || ''));
      expect(receivedBody).toContain('42');
      expect(verdict.serial || '').toContain('POST-CODE:200');
      await page.evaluate(() => window.OpenHWE2E.stop());
    } finally {
      srv.close();
    }
  });

  test('Web Server Output Control toggles LED via host port forwarding', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', x: 100, y: 100, attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'iot-web', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:05:02' } },
        { id: 'led1', type: 'openhw-led', x: 350, y: 100, attrs: { color: 'red' } },
      ],
      wires: [
        { from: 'esp1:2', to: 'led1:A' },
        { from: 'esp1:GND.1', to: 'led1:K' },
      ],
      code,
    }), WEBSERVER_LED_CODE);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'WEB-CTRL-READY', telemetryMode: 'detail',
    }));
    const ipMatch = String(verdict.serial || '').match(/WEB-IP=(192\.168\.4\.\d+)/);
    expect(ipMatch).not.toBeNull();
    const stRes = await fetch('http://127.0.0.1:5030/api/status');
    const stJson = await stRes.json();
    const lease = (stJson.globalLeases || []).find((l) => l.ip === ipMatch[1]);
    expect(lease?.fwdPort).toBeGreaterThan(0);

    const ctrlRes = await fetch(`http://127.0.0.1:${lease.fwdPort}/led?state=1`);
    expect(ctrlRes.status).toBe(200);
    expect(await ctrlRes.text()).toBe('LED_ON');

    await page.evaluate(() => window.OpenHWE2E.run({ forMs: 2500, selectTelemetry: ['led1'], telemetryMode: 'detail' }));
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const led = (snap.telemetry || []).find((t) => t.id === 'led1');
    console.log('WEB_CTRL led:', JSON.stringify(led?.details?.custom || led?.details?.state || {}));
    expect(Boolean(led?.details?.custom?.glow || led?.details?.state?.glow || led?.details?.state?.illuminated)).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('MQTT IoT PubSubClient publish through gateway NAT', async ({ page }) => {
    let mqttPayload = '';
    const broker = net.createServer((sock) => {
      sock.on('data', (buf) => {
        const type = buf[0] >> 4;
        if (type === 1) { // CONNECT -> CONNACK
          sock.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
        } else if (type === 3) { // PUBLISH
          mqttPayload += buf.toString('utf8');
        } else if (type === 12) { // PINGREQ -> PINGRESP
          sock.write(Buffer.from([0xd0, 0x00]));
        }
      });
    });
    await new Promise((r) => broker.listen(1883, '127.0.0.1', r));
    try {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(7000);
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
      await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'esp1', type: 'openhw-esp32sc', x: 100, y: 100,
          attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'iot-mqtt', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:05:03' },
        }],
        wires: [],
        code,
      }), MQTT_CODE);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'MQTT-DONE', telemetryMode: 'detail',
      }));
      console.log('MQTT serial:', JSON.stringify(verdict.serial || ''), 'broker payload:', JSON.stringify(mqttPayload));
      expect(verdict.serial || '').toContain('MQTT-PUB=1');
      expect(mqttPayload).toContain('hello-mqtt');
      await page.evaluate(() => window.OpenHWE2E.stop());
    } finally {
      broker.close();
    }
  });

  test('WebSocket handshake and frame exchange through gateway NAT', async ({ page }) => {
    const wsSrv = http.createServer();
    wsSrv.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'];
      const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      );
      const msg = Buffer.from('WS-HELLO');
      socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
    });
    await new Promise((r) => wsSrv.listen(8094, '127.0.0.1', r));
    try {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(7000);
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
      await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'esp1', type: 'openhw-esp32sc', x: 100, y: 100,
          attrs: { gateway: 1, gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', room: 'iot-ws', ssid: 'ESP-GUEST', macAddress: '24:6F:28:00:05:04' },
        }],
        wires: [],
        code,
      }), WS_CODE);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'WS-DONE', telemetryMode: 'detail',
      }));
      console.log('WS serial:', JSON.stringify(verdict.serial || ''));
      expect(verdict.serial || '').toContain('WS-DONE');
      await page.evaluate(() => window.OpenHWE2E.stop());
    } finally {
      wsSrv.close();
    }
  });
});

