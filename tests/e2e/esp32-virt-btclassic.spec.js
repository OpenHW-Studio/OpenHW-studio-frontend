import { test, expect } from '@playwright/test';

// Bluetooth Classic (BR/EDR) minimal guest-path cell: backend-compiled
// Arduino BluetoothSerial (SPP) sketch on classic silicon (ESP32 + SC
// shells, same LX6 runner/VHCI path). The runner installs the engine's
// virtual controller from the backend-supplied guest ELF (firmwareElf ->
// startBle), which is the same transport engine native suites prove for
// BR/EDR HCI reset/inquiry/create-connection + SCO routing
// (esp32/src/ble.rs). Verdict = exact guest serial: SerialBT.begin()
// returns 1 and the sketch reaches its ready marker with no client
// connected. This does NOT claim SPP data transit to a host peer, SCO
// audio, or A2DP — those need a BR/EDR host peer the runner does not yet
// wire (forwarded HCI here is LE/Bumble-oriented); pinpointed in the
// sweep report.
//
// Sweep-D1 (2026-12-15, pin 2c2f2aa2): adds the CAM row. openhw-esp32-cam
// resolves to the classic LX6 FQBN (esp32:esp32:esp32 — see
// esp32-cam-http-gateway.spec.js header), so the backend compile is the
// same Bluedroid path already green on classic/SC; this cell proves the
// cam board preset boots it on the same runner/VHCI path.
//
// Env: VIRT_CHIP=esp32|sc|cam

const CHIP_ONLY = process.env.VIRT_CHIP || '';
const CHIPS = [
  { key: 'esp32', type: 'openhw-esp32' },
  { key: 'sc', type: 'openhw-esp32sc' },
  { key: 'cam', type: 'openhw-esp32-cam' },
].filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

const BT_CODE = [
  '#include "BluetoothSerial.h"',
  'BluetoothSerial SerialBT;',
  'void setup() {',
  '  Serial.begin(115200); delay(1000);',
  '  Serial.println("BTCLS-START");',
  '  bool ok = SerialBT.begin("ESP32-BT-CLS");',
  '  Serial.print("BTCLS-BEGIN:"); Serial.println(ok ? 1 : 0);',
  '  Serial.print("BTCLS-CLIENT:"); Serial.println(SerialBT.hasClient() ? 1 : 0);',
  '  Serial.println("BTCLS-READY");',
  '}',
  'void loop() { delay(5000); }',
].join('\n');

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 300)));
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

test.describe('virt Bluetooth Classic SPP init (classic/SC/CAM)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of CHIPS) {
    test(`BluetoothSerial begin on ${chip.type}`, async ({ page }) => {
      const setup = await page.evaluate(({ type, code }) => window.OpenHWE2E.setupCircuit({
        components: [{
          id: 'esp1', type, x: 100, y: 100,
          attrs: { macAddress: '24:6F:28:14:00:01' },
        }],
        wires: [],
        code,
      }), { type: chip.type, code: BT_CODE });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'BTCLS-READY', telemetryMode: 'detail',
      }));
      console.log('VIRT_BTCLS', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 700),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('BTCLS-BEGIN:1');
      expect(verdict.serial || '').toContain('BTCLS-CLIENT:0');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
