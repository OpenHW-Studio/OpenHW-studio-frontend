import { test, expect } from '@playwright/test';

// Pico 2 RV32 (Hazard3) PWM via arduino-pico's HIGH-LEVEL analogWrite().
//
// The old engine decoded PACKH (used by pico-sdk's __mulsf3 float helper)
// only with funct3=5; the arduino-pico 6.0.0 Hazard3 toolchain emits
// funct3=7, so every analogWrite() trapped into SRAM 0x20000686. With the
// dual encoding decoded, the guest's float divider math completes and the
// host servo model sees the 50 Hz pulse — this cell asserts that host state,
// not just the guest's serial.
//
// M0+/M33 keep their own PWM cells (buzzer/servo in pico-components.spec.js);
// the M33 FPU gap is unchanged, hence this cell is RV32-only.
const CODE = `#include <Arduino.h>
void setup(){
  Serial1.begin(115200);
  Serial1.println("RVPWM_START");
  pinMode(16, OUTPUT);
  analogWriteFreq(100);  // arduino-pico clamps <100 Hz to 100 Hz
  analogWrite(16, 38);   // 38/255 of 100 Hz ~= 1490 us -> ~90 degrees
  Serial1.println("RVPWM_SET");
}
void loop(){ Serial1.println("RVPWM_TICK"); delay(500); }
`;

test.describe('Pico 2 RV32 analogWrite PWM (host servo truth)', () => {
  test.setTimeout(300000);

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

  test('RV32 analogWrite drives a servo to ~90 degrees', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'b1', type: 'openhw-pico-2', attrs: { arch: 'rv32' }, x: 100, y: 100 },
        { id: 'c1', type: 'openhw-servo', attrs: {}, x: 480, y: 120 },
      ],
      wires: [
        { from: 'b1:3V3', to: 'c1:V+' },
        { from: 'b1:GND', to: 'c1:GND' },
        { from: 'b1:GP16', to: 'c1:PWM' },
      ],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 30000, serialNeedle: 'RVPWM_SET', telemetryMode: 'detail',
      selectTelemetry: ['c1'],
    }));
    expect(verdict.ok).toBe(true);
    const s = (verdict.liveOop || {}).c1 || {};
    console.log('RVPWM verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('RVPWM serial:', JSON.stringify(String(verdict.serial || '').slice(0, 400)));
    console.log('RVPWM host servo:', JSON.stringify({
      angle: s.angle, pulseUs: s.pwmPulseUs, freq: s.pwmFrequencyHz, duty: s.pwmDutyCycle,
    }));

    // Guest got past the former illegal-instruction trap.
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('RVPWM_START');
    expect(verdict.serial || '').toContain('RVPWM_SET');
    expect(verdict.serial || '').toContain('RVPWM_TICK');

    // HOST TRUTH: the component model saw the PWM pulse the guest generated.
    expect(Number(s.pwmFrequencyHz)).toBeGreaterThan(95);
    expect(Number(s.pwmFrequencyHz)).toBeLessThan(105);
    expect(Number(s.pwmPulseUs)).toBeGreaterThan(1400);
    expect(Number(s.pwmPulseUs)).toBeLessThan(1600);
    expect(Math.abs(Number(s.angle) - 90)).toBeLessThan(15);

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  });
});
