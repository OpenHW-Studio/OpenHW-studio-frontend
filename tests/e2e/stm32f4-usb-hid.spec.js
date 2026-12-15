import { test, expect } from '@playwright/test';

// F4 USB HID in-app (runner-hosted): the engine's usb_hid_test firmware
// (HID interrupt-IN reports + class requests, FIXEDBIN via board attr)
// enumerates against the RUNNER playing USB host with kind=hid (engine
// usbhost.js parity: dev/cfg/lang/str2 descriptors, SET_ADDRESS,
// SET_CONFIGURATION, EP1 report takes, GET_DESCRIPTOR report-desc,
// SET/GET_PROTOCOL, SET/GET_IDLE, SET_REPORT, STALL probe, 3rd report).
// NOTE (engine guest defect, node-proven on v141): usb_hid_test/main.c
// decodes GRXSTSP PKTSTS at bits [24:21] (generic DWC) while silicon/model
// place it at [20:17] (STM32F4 GRXSTSP) — the guest never answers the
// first SETUP until the engine rebuilds it with >>17 (CDC firmware was
// fixed engine-side in §55; HID/MSC were not). This spec therefore FAILS
// at takeDev today and passes unchanged once the guest bin is rebuilt.
const CODE = 'void setup() {}\nvoid loop() {}\n';

test.describe('F4 USB HID (runner-hosted)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('HID enumeration + class requests + reports', async ({ page }) => {
    page.on('console', (m) => { const t = m.text(); if (t.includes('USBDBG')) console.log('USBDBG-CONSOLE:', t.slice(0, 300)); });
    page.on('worker', (w) => w.on('console', (m) => { const t = m.text(); if (t.includes('USBDBG')) console.log('USBDBG-WORKER:', t.slice(0, 300)); }));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'f41', type: 'openhw-stm32f4', attrs: { firmware: '/firmware/f4/usb_hid_test.bin' }, x: 100, y: 100 },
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
      forMs: 90000, selectTelemetry: ['usb1'], serialNeedle: 'USB hid done', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('USB-HID reasons:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('USB-HID serial head:', (verdict.serial || '').slice(0, 500));
    console.log('USB-HID liveOop:', JSON.stringify(verdict.liveOop && verdict.liveOop.usb1));
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('USB enum done');
    expect(verdict.serial || '').toContain('USB hid done');
    expect(verdict.serial || '').toContain('USB_HOST:PASS');
    const sink = (verdict.liveOop || {}).usb1;
    expect(sink).toBeTruthy();
    expect(String(sink.enumState)).toBe('enumerated');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
