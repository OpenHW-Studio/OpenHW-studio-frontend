import { test, expect } from '@playwright/test';

// F4 USB MSC in-app (runner-hosted): the engine's usb_msc_test firmware
// (bulk-only transport, FIXEDBIN via board attr) enumerates against the
// RUNNER playing USB host with kind=msc (engine usbhost.js parity:
// descriptors, SET_ADDRESS/CONFIGURATION, GET_MAX_LUN, then CBW EP1 OUT /
// data+CSW EP1 IN rounds: TEST UNIT READY, INQUIRY, REQUEST SENSE,
// READ CAPACITY(10), READ(10)).
// NOTE (engine guest defect, node-proven on v141): same >>21 PKTSTS
// decode issue as the HID firmware (see stm32f4-usb-hid.spec.js) — the
// guest prints "USB FAIL rx" at the first SETUP until the engine rebuilds
// usb_msc_test with the STM32 [20:17] decode. This spec FAILS at takeDev
// today and passes unchanged once the guest bin is rebuilt.
const CODE = 'void setup() {}\nvoid loop() {}\n';

test.describe('F4 USB MSC (runner-hosted)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('MSC enumeration + BOT rounds', async ({ page }) => {
    page.on('console', (m) => { const t = m.text(); if (t.includes('USBDBG')) console.log('USBDBG-CONSOLE:', t.slice(0, 300)); });
    page.on('worker', (w) => w.on('console', (m) => { const t = m.text(); if (t.includes('USBDBG')) console.log('USBDBG-WORKER:', t.slice(0, 300)); }));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'f41', type: 'openhw-stm32f4', attrs: { firmware: '/firmware/f4/usb_msc_test.bin' }, x: 100, y: 100 },
        { id: 'usb1', type: 'openhw-usb-device', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'f41:5V', to: 'usb1:VCC' },
        { from: 'f41:GND.1', to: 'usb1:GND' },
      ],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: ['usb1'], serialNeedle: 'USB msc done', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('USB-MSC reasons:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('USB-MSC serial head:', (verdict.serial || '').slice(0, 500));
    console.log('USB-MSC liveOop:', JSON.stringify(verdict.liveOop && verdict.liveOop.usb1));
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('USB enum done');
    expect(verdict.serial || '').toContain('USB msc done');
    expect(verdict.serial || '').toContain('USB_HOST:PASS');
    const sink = (verdict.liveOop || {}).usb1;
    expect(sink).toBeTruthy();
    expect(String(sink.enumState)).toBe('enumerated');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
