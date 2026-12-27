import { test, expect } from '@playwright/test';

// Secure-boot refusal surfacing (RP2354B): board attrs secureBoot=1 +
// secureBootOtpPubkeyHash arm the engine gate (_picoemu_set_secure_boot)
// before load. The backend-compiled arduino-pico UF2 is unsigned (no
// SIGNATURE item), so with an OTP pubkey hash bound the engine gate
// (secureboot_gate: SB_NONE + OTP set → refuse) must refuse the load;
// the runner then publishes secureBootStatus/secureBootRefused on the
// board instance (raw worker-state mirror: verdict.liveOop) instead of
// a silently dead board. The guest therefore never prints.
test.describe('Pico secure boot (RP2354B)', () => {
  test.setTimeout(240000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('unsigned image refused with secureBoot+OTP surfaces status', async ({ page }) => {
    const logs = [];
    page.on('console', (msg) => {
      const t = msg.text();
      if (/SECBOOT|PicoRunner|secure|Worker|BOOT/i.test(t)) logs.push(t.slice(0, 400));
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        {
          id: 'sb1',
          type: 'openhw-pico-2354b',
          attrs: { secureBoot: '1', secureBootOtpPubkeyHash: '0'.repeat(64) },
          x: 100, y: 100,
        },
      ],
      wires: [],
      code: 'void setup(){Serial.begin(9600);Serial.println("SB_READY");}\nvoid loop(){Serial.println("SB_TICK");delay(500);}\n',
    }));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 20000, serialNeedle: 'SB_TICK', selectTelemetry: ['sb1'], telemetryMode: 'detail',
    }));
    console.log('SB reasons:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('SB serial:', JSON.stringify(verdict.serial || ''));
    console.log('SB liveOop:', JSON.stringify(verdict.liveOop || {}).slice(0, 3000));
    console.log('SB telemetry0:', JSON.stringify((verdict.telemetry || [])[0] || null).slice(0, 1500));
    console.log('SB console:', JSON.stringify(logs).slice(0, 4000));
    // Refused load: the guest never runs (no serial), and the refusal is
    // visible — the runner's console verdict names the status/code. (The
    // board's setState mirror is not surfaced in the e2e verdict for ARM
    // boards — same known limit as bleUp in pico-ble.spec — so the console
    // verdict + dead guest are the browser-visible evidence here; the
    // setState publish itself is unit-covered in pico-chip-boards.test.mjs.)
    expect(verdict.serial || '').not.toContain('SB_TICK');
    expect(verdict.pass).toBe(false);
    expect(logs.some((l) => /secure boot REFUSED/.test(l) && /refused-unsigned/.test(l))).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
