import { test, expect } from '@playwright/test';

const BOARDS = [
  { type: 'openhw-pi3', label: 'pi3' },
  { type: 'openhw-pi4', label: 'pi4' },
  { type: 'openhw-pi5', label: 'pi5' },
];

function sketch() {
  return `
import time
import smbus
import RPi.GPIO as GPIO

GPIO.setmode(GPIO.BCM)
pwm = GPIO.PWM(18, 1000)
pwm.start(50)

bus = smbus.SMBus(1)
for cmd in (0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40, 0x8D, 0x14,
            0x20, 0x00, 0xA1, 0xC8, 0xDA, 0x12, 0x81, 0xCF, 0xD9, 0xF1,
            0xDB, 0x40, 0xA4, 0xA6, 0xAF):
    bus.write_i2c_block_data(0x3C, 0x00, [cmd])
for page in range(8):
    pattern = 0xAA if (page % 2 == 0) else 0x55
    bus.write_i2c_block_data(0x3C, 0x40, [pattern] * 128)

print('RPI_DISPLAY_SOUND_OK', flush=True)
`.trim() + '\n';
}

test.describe('Raspberry Pi 3/4/5 — Display (SSD1306 OLED) + Sound (PWM Buzzer)', () => {
  test.setTimeout(180000);

  for (const b of BOARDS) {
    test(`${b.type}: OLED renders + Buzzer sounds at 1 kHz`, async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
      });
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
      await page.waitForTimeout(4000);

      const setup = await page.evaluate(({ type, py }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'pi1', type, attrs: { env: 'micropython' }, x: 100, y: 100 },
          { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 420, y: 100 },
          { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 420, y: 280 },
        ],
        wires: [
          { from: 'pi1:2', to: 'oled1:SDA' },
          { from: 'pi1:3', to: 'oled1:SCL' },
          { from: 'pi1:3V3', to: 'oled1:VCC' },
          { from: 'pi1:GND.1', to: 'oled1:GND' },
          { from: 'pi1:18', to: 'bz1:SIG' },
          { from: 'pi1:GND.1', to: 'bz1:GND' },
        ],
        code: py,
      }), { type: b.type, py: sketch() });
      expect(setup.ok).toBe(true);

      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 45000,
        selectTelemetry: ['oled1', 'bz1'],
        serialNeedle: 'RPI_DISPLAY_SOUND_OK',
        telemetryMode: 'detail',
      }));
      console.log(`${b.label} verdict:`, JSON.stringify({ ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, serial: String(verdict.serial || '').slice(-300) }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);

      const oled = (verdict.telemetry || []).find((t) => t.id === 'oled1');
      const bz = (verdict.telemetry || []).find((t) => t.id === 'bz1');
      const oledLit = Array.from(oled?.details?.state?.vram || []).filter((v) => v).length;
      const bzCustom = bz?.details?.custom || bz?.details?.metrics?.custom || {};

      console.log(`${b.label} OLED lit=${oledLit} i2cRx=${oled?.details?.state?.i2cRxBytes} | BZ=${JSON.stringify(bzCustom)}`);
      await page.screenshot({ path: `.tmp-vitest/rpi-${b.label}.png` });
      expect(oledLit).toBe(1024);
      expect(String(bzCustom.status || '')).toBe('Buzzing');
      expect(String(bzCustom.frequency || '')).toContain('1000');

      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});

