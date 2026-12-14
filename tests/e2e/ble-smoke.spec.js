import { test, expect } from '@playwright/test';

const PICO_W_BLE_SKETCH = `#include <BLE.h>

BLEService myService(BLEUUID("4ae60001-a1ad-46b0-8234-88a23ad055b9"));
BLECharacteristic *myChar;

void setup() {
  Serial1.begin(115200);
  BLE.begin("PicoW-BLE");

  myChar = new BLECharacteristic(
    BLEUUID("4ae60002-a1ad-46b0-8234-88a23ad055b9"),
    BLERead | BLENotify,
    "Status"
  );
  myChar->setValue(String("Hello"));
  myService.addCharacteristic(myChar);

  BLE.server()->addService(&myService);
  BLE.startAdvertising();
  Serial1.println("PicoW BLE advertising started");
}

void loop() {
  delay(1000);
}
`;

const ESP32S3_BLE_SKETCH = `#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

#define SERVICE_UUID        "181A"
#define CHARACTERISTIC_UUID "2A6E"

BLECharacteristic *pCharacteristic;
bool deviceConnected = false;

class MyServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) { deviceConnected = true; }
  void onDisconnect(BLEServer* pServer) { deviceConnected = false; BLEDevice::startAdvertising(); }
};

void setup() {
  Serial.begin(115200);
  BLEDevice::init("ESP32S3_BLE");
  BLEServer *pServer = BLEDevice::createServer();
  pServer->setCallbacks(new MyServerCallbacks());
  BLEService *pService = pServer->createService(SERVICE_UUID);
  pCharacteristic = pService->createCharacteristic(
    CHARACTERISTIC_UUID,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY
  );
  pCharacteristic->addDescriptor(new BLE2902());
  pService->start();
  BLEAdvertising *pAdvertising = BLEDevice::getAdvertising();
  pAdvertising->addServiceUUID(SERVICE_UUID);
  pAdvertising->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.println("Advertising as ESP32S3_BLE...");
}

void loop() { delay(1000); }
`;

test.describe('BLE smoke tests (Pico W + ESP32-S3)', () => {
  test.setTimeout(240000);

  test('Pico W BLE advertising sketch prints serial', async ({ page }) => {
    const wLogs = [];
    page.on('console', (m) => { if (/PicoBLE|PicoRunner|Compile|Error/i.test(m.text())) wLogs.push(`[${m.type()}] ${m.text().slice(0, 200)}`); });
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'picow1', type: 'openhw-pico-w', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }), PICO_W_BLE_SKETCH);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 16000,
      serialNeedle: 'PicoW BLE advertising started',
      telemetryMode: 'detail',
    }));
    const compileInfo = await page.evaluate(() => ({
      res: window.__openhwLastCompileResult || null,
      fqbn: window.__openhwLastCompilePayload?.fqbn || null,
    }));
    console.log('PICOW_BLE:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, errors: verdict.errors, compileInfo, serial: verdict.serial, wLogs: wLogs.slice(-20) }));
    await page.evaluate(() => window.OpenHWE2E.stop());
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
  });

  test('ESP32-S3 BLE advertising sketch prints serial', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 's3_1', type: 'openhw-esp32s3', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }), ESP32S3_BLE_SKETCH);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000,
      serialNeedle: 'Advertising as ESP32S3_BLE...',
      telemetryMode: 'detail',
    }));
    console.log('ESP32S3_BLE:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, serial: String(verdict.serial || '').slice(-300) }));
    await page.evaluate(() => window.OpenHWE2E.stop());
    expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
  });
});

