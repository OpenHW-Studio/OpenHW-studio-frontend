import { test, expect } from '@playwright/test';

const PICOW_BLE_SCAN = [
  '#include <BTstackLib.h>',
  'void advertisementCallback(BLEAdvertisement *adv) {',
  '  Serial.print("REAL-SCAN ");',
  '  Serial.print(adv->getBdAddr()->getAddressString());',
  '  Serial.print(" RSSI=");',
  '  Serial.println(adv->getRssi());',
  '}',
  'void setup() {',
  '  Serial.begin(115200);',
  '  BTstack.setBLEAdvertisementCallback(advertisementCallback);',
  '  BTstack.setup("OpenHW-PicoW-Real");',
  '  BTstack.bleStartScanning();',
  '  Serial.println("PICOW-SCAN-START");',
  '}',
  'unsigned long last = 0;',
  'void loop() {',
  '  BTstack.loop();',
  '  if (millis() - last >= 2500) { last = millis(); BTstack.bleStopScanning(); BTstack.bleStartScanning(); }',
  '  delay(10);',
  '}',
].join('\n');

const ESP32C3_BLE_SCAN = [
  '#include <BLEDevice.h>',
  '#include <BLEScan.h>',
  '#include <BLEAdvertisedDevice.h>',
  'void setup() {',
  '  Serial.begin(115200); delay(500);',
  '  BLEDevice::init("OpenHW-C3-Real");',
  '  BLEScan *scan = BLEDevice::getScan();',
  '  scan->setActiveScan(true);',
  '  BLEScanResults *res = scan->start(3, false);',
  '  int n = res ? res->getCount() : 0;',
  '  for (int i = 0; i < n; i++) {',
  '    BLEAdvertisedDevice d = res->getDevice(i);',
  '    Serial.print("REAL-SCAN ");',
  '    Serial.print(d.getAddress().toString().c_str());',
  '    Serial.print(" RSSI=");',
  '    Serial.println(d.getRSSI());',
  '  }',
  '  Serial.println("C3-SCAN-DONE");',
  '}',
  'void loop() { delay(500); }',
].join('\n');

test.describe('OS BLE real-device bridge with simulated Pico W and ESP32-C3', () => {
  test.setTimeout(300000);
  let realDevices = [];

  test.beforeAll(async () => {
    const scanRes = await fetch('http://127.0.0.1:5030/api/os-ble/scan', { method: 'POST' });
    expect(scanRes.ok).toBe(true);
    const scanJson = await scanRes.json();
    expect(scanJson.ok).toBe(true);
    expect(Array.isArray(scanJson.devices)).toBe(true);
    expect(scanJson.devices.length).toBeGreaterThan(0);

    const syncRes = await fetch('http://127.0.0.1:5030/api/os-ble/sync-virtual', { method: 'POST' });
    expect(syncRes.ok).toBe(true);
    const syncJson = await syncRes.json();
    expect(syncJson.ok).toBe(true);

    const stRes = await fetch('http://127.0.0.1:5030/api/status');
    const stJson = await stRes.json();
    realDevices = (stJson.bumble && stJson.bumble.virtualDevices) || [];
    console.log('Synced real+virtual BLE devices:', realDevices.slice(0, 4).map((d) => `${d.name}@${d.mac}(${d.rssi})`));
    expect(realDevices.length).toBeGreaterThan(1);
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

  test('Pico W scans real nearby BLE devices synced from built-in hci0', async ({ page }) => {
    const target = realDevices.find((d) => d.id && String(d.id).startsWith('osble-')) || realDevices[0];
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });

    const setup = await page.evaluate(({ code, devs }) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'picow1', type: 'openhw-pico-w', x: 100, y: 100, attrs: { ble: 'virtual', bleDeviceName: 'OpenHW-PicoW-Real', macAddress: '28:CD:C1:11:44:01' } },
        { id: 'ble_net', type: 'openhw-ble-network', x: 350, y: 100, attrs: { bleAirMode: 'virtual', bleVirtualDevices: JSON.stringify(devs) } },
      ],
      wires: [],
      code,
    }), { code: PICOW_BLE_SCAN, devs: realDevices.slice(0, 6) });
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(({ mac }) => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: mac, telemetryMode: 'detail',
    }), { mac: target.mac });
    console.log('PicoW real BLE serial:', JSON.stringify(String(verdict.serial || '').slice(0, 600)));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '').toLowerCase()).toContain(String(target.mac).toLowerCase());
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP32-C3 scans real nearby BLE devices synced from built-in hci0', async ({ page }) => {
    const target = realDevices.find((d) => d.id && String(d.id).startsWith('osble-')) || realDevices[0];
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });

    const setup = await page.evaluate(({ code, devs }) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32c3', x: 100, y: 100, attrs: { ble: 'virtual', bleDeviceName: 'OpenHW-C3-Real', macAddress: '24:6F:28:AA:44:02' } },
        { id: 'ble_net', type: 'openhw-ble-network', x: 350, y: 100, attrs: { bleAirMode: 'virtual', bleVirtualDevices: JSON.stringify(devs) } },
      ],
      wires: [],
      code,
    }), { code: ESP32C3_BLE_SCAN, devs: realDevices.slice(0, 6) });
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'C3-SCAN-DONE', telemetryMode: 'detail',
    }));
    console.log('ESP32-C3 real BLE serial:', JSON.stringify(String(verdict.serial || '').slice(0, 600)));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '').toLowerCase()).toContain(String(target.mac).toLowerCase());
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

