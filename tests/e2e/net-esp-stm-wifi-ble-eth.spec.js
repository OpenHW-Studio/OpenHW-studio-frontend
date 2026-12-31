import { test, expect } from '@playwright/test';

const ESP32_WIFI_CODE = `#include <WiFi.h>
void setup() {
  Serial.begin(115200);
  delay(800);
  Serial.println("ESP-WIFI-START");
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  delay(200);
  int n = WiFi.scanNetworks();
  Serial.print("SCAN n=");
  Serial.println(n);
  Serial.println("ESP-WIFI-DONE");
}
void loop() { delay(2000); }
`;

const ESP32_BLE_CODE = `#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

#define SERVICE_UUID        "181A"
#define CHARACTERISTIC_UUID "2A6E"

void setup() {
  Serial.begin(115200);
  delay(800);
  Serial.println("ESP-BLE-START");
  BLEDevice::init("ESP32_CLASSIC_BLE");
  BLEServer *pServer = BLEDevice::createServer();
  BLEService *pService = pServer->createService(SERVICE_UUID);
  BLECharacteristic *pChar = pService->createCharacteristic(
    CHARACTERISTIC_UUID,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY
  );
  pChar->addDescriptor(new BLE2902());
  pService->start();
  BLEAdvertising *pAdv = BLEDevice::getAdvertising();
  pAdv->addServiceUUID(SERVICE_UUID);
  BLEDevice::startAdvertising();
  Serial.println("ESP-BLE-DONE");
}
void loop() { delay(2000); }
`;

const ESP32_ETH_CODE = `#include <ETH.h>
void setup() {
  Serial.begin(115200);
  delay(800);
  Serial.println("ESP-ETH-START");
  bool ok = ETH.begin(ETH_PHY_LAN8720, 0, 23, 18, -1, ETH_CLOCK_GPIO0_IN);
  Serial.print("ETH_BEGIN=");
  Serial.println(ok ? 1 : 0);
  Serial.println("ESP-ETH-DONE");
}
void loop() { delay(2000); }
`;

const STM32F4_ETH_CODE = 'void setup() {}\nvoid loop() {}\n';

async function openSim(page) {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await page.waitForTimeout(2000);
}

test.describe('Net smoke: ESP32 Classic (Wi-Fi/BLE/ETH) + STM32F4 (ETH)', () => {
  test.setTimeout(240000);

  test('ESP32 Classic Wi-Fi scan init', async ({ page }) => {
    await openSim(page);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'esp1', type: 'openhw-esp32', x: 100, y: 100,
        attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', macAddress: '24:6F:28:00:00:31' },
      }],
      wires: [],
      code,
    }), ESP32_WIFI_CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'ESP-WIFI-DONE', telemetryMode: 'detail',
    }));
    const speedPct = verdict.telemetry?.speedPct ?? verdict.speedPct ?? 'n/a';
    console.log('NET_ESP32_WIFI:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, speedPct, reasons: verdict.reasons || [], serial: (verdict.serial || '').slice(0, 300) }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP32 Classic BLE advertising init', async ({ page }) => {
    await openSim(page);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'esp1', type: 'openhw-esp32', x: 100, y: 100,
        attrs: {},
      }],
      wires: [],
      code,
    }), ESP32_BLE_CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'ESP-BLE-DONE', telemetryMode: 'detail',
    }));
    const speedPct = verdict.telemetry?.speedPct ?? verdict.speedPct ?? 'n/a';
    console.log('NET_ESP32_BLE:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, speedPct, reasons: verdict.reasons || [], serial: (verdict.serial || '').slice(0, 300) }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP32 Classic Ethernet LAN8720 init', async ({ page }) => {
    await openSim(page);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'esp1', type: 'openhw-esp32', x: 100, y: 100,
        attrs: { gateway: '1', gatewayUrl: 'ws://127.0.0.1:5030/api/network-gateway', macAddress: '24:6F:28:13:00:01', eth: '1' },
      }],
      wires: [],
      code,
    }), ESP32_ETH_CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'ESP-ETH-DONE', telemetryMode: 'detail',
    }));
    const speedPct = verdict.telemetry?.speedPct ?? verdict.speedPct ?? 'n/a';
    console.log('NET_ESP32_ETH:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, speedPct, reasons: verdict.reasons || [], serial: (verdict.serial || '').slice(0, 300) }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('STM32F4 Ethernet DHCP firmware init', async ({ page }) => {
    await openSim(page);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'f41', type: 'openhw-stm32f4', x: 100, y: 100,
        attrs: { firmware: '/firmware/f4/eth_dhcp.bin', ethIrq: 'on' },
      }],
      wires: [],
      code,
    }), STM32F4_ETH_CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, serialNeedle: '=== DHCP', telemetryMode: 'detail',
    }));
    const speedPct = verdict.telemetry?.speedPct ?? verdict.speedPct ?? 'n/a';
    console.log('NET_STM32F4_ETH:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, speedPct, reasons: verdict.reasons || [], serial: (verdict.serial || '').slice(0, 400) }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
