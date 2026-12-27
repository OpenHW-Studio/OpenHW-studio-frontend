import { test, expect } from '@playwright/test';

// Sweep-D1 BLE C5 cell (2026-12-15, pin 2c2f2aa2...):
// Backend compile probes FIRST (direct curl, esp32:esp32:esp32c5):
//  - Bluedroid BLEDevice sketch      -> 200, bin+elf, clean
//  - NimBLEDevice sketch             -> 200, bin+elf, clean
// so arduino-esp32 core 3.3.10 ships C5 BLE. Runtime: the compiled
// Bluedroid GATT-server sketch (same shape proven on S3 in
// ble-smoke.spec.js) on openhw-esp32c5 with the runner's opt-in
// built-in virtual controller (attrs ble:1 + bleConnect:connect;
// esp32sc-runner startBle installs it from the backend-supplied
// guest ELF, firmwareElf -> esp32sim_ble_virtual). Verdict = guest
// serial advertising marker + engine host-truth (advertising +
// connected handle) lines, mirroring esp32sc-ble.spec.js. No
// assertion weakened vs that cell; if the C5 ELF hook install is
// rejected by the pinned engine this fails with the rc pinpointed.

const BLE_C5_SKETCH = [
  '#include <BLEDevice.h>',
  '#include <BLEServer.h>',
  '#include <BLEUtils.h>',
  '#include <BLE2902.h>',
  '#define SERVICE_UUID        "181A"',
  '#define CHARACTERISTIC_UUID "2A6E"',
  'BLECharacteristic *pCharacteristic;',
  'bool deviceConnected = false;',
  'class MyServerCallbacks : public BLEServerCallbacks {',
  '  void onConnect(BLEServer* pServer) { deviceConnected = true; }',
  '  void onDisconnect(BLEServer* pServer) { deviceConnected = false; BLEDevice::startAdvertising(); }',
  '};',
  'void setup() {',
  '  Serial.begin(115200);',
  '  BLEDevice::init("ESP32C5_BLE");',
  '  BLEServer *pServer = BLEDevice::createServer();',
  '  pServer->setCallbacks(new MyServerCallbacks());',
  '  BLEService *pService = pServer->createService(SERVICE_UUID);',
  '  pCharacteristic = pService->createCharacteristic(',
  '    CHARACTERISTIC_UUID,',
  '    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY',
  '  );',
  '  pCharacteristic->addDescriptor(new BLE2902());',
  '  pService->start();',
  '  BLEAdvertising *pAdvertising = BLEDevice::getAdvertising();',
  '  pAdvertising->addServiceUUID(SERVICE_UUID);',
  '  pAdvertising->setScanResponse(true);',
  '  BLEDevice::startAdvertising();',
  '  Serial.println("Advertising as ESP32C5_BLE...");',
  '}',
  'void loop() { delay(1000); }',
].join('\n');

test.describe('virt BLE C5 GATT server (virtual controller)', () => {
  test.setTimeout(360000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('C5BLE_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('C5BLE_WORKER:', t.slice(0, 500));
      }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
    await page.waitForTimeout(3000);
  });

  function hostTruth() {
    const line = workerLines.find((l) => l.includes('BLE host truth'));
    if (!line) return null;
    try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
  }

  test('BLEDevice GATT server advertises and virtual peer connects on openhw-esp32c5', async ({ page }) => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'board1', type: 'openhw-esp32c5', x: 100, y: 100,
        attrs: { ble: '1', bleConnect: 'connect', macAddress: '24:6F:28:15:00:01' },
      }],
      wires: [],
      code,
    }), BLE_C5_SKETCH);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'Advertising as ESP32C5_BLE...', telemetryMode: 'detail',
    }));
    console.log('C5BLE_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: String(verdict.serial || '').slice(-600),
    }));
    const truth = hostTruth();
    console.log('C5BLE_HOST', JSON.stringify(truth));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('Advertising as ESP32C5_BLE...');
    expect(truth).not.toBeNull();
    expect(truth.elfRc).toBe(0);
    expect(truth.connect).toBe('connect');
    expect(truth.connectRc).toBe(0);
    const lines = (truth.lines || []).map(String).join('\n');
    expect(lines).toContain(' advertising ');
    expect(lines).toContain('connected handle=0x0001 guest=peripheral');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
