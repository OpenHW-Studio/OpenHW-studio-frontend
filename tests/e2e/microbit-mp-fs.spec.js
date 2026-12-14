import { test, expect } from '@playwright/test';

// MicroPython on-device filesystem + module import, on the real guest.
// MBFS lives in internal flash (filesystem.ld: _fs_start 0x6D000,
// _fs_end 0x73000). The engine now programs flash with AND-only semantics
// (as real flash does) and applies staged page erases lazily, so
// `open(...,'w')` bytes survive `close()` and the module loader can find
// and execute the saved file.
//
// Host truth: the guest lists its own file and the IMPORTED module prints
// 42 — a value that exists only in the bytes the host watched get written
// to flash, not in main.py. The verdict itself must be clean.
const MP_MAIN = `
from microbit import *
import os
f = open('mylib.py', 'w')
f.write('print(42)')
f.close()
print('LIST', os.listdir())
import mylib
print('MP_FS_DONE')
`.trim() + '\n';

test.describe('micro:bit v2 MicroPython filesystem (module import)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('guest writes a module and imports it', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'mb1', type: 'openhw-microbit-v2', attrs: { env: 'micropython' }, x: 100, y: 100 }],
      wires: [],
      code: '// main.py installed below',
    }));
    expect(setup.ok).toBe(true);
    const setup2 = await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { mb1: mp } }), MP_MAIN);
    expect(setup2.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: ['mb1'], serialNeedle: 'MP_FS_DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('MP-FS reasons:', JSON.stringify(verdict.reasons || []));
    const serial = String(verdict.serial || '');
    console.log('MP-FS serial tail:', JSON.stringify(serial.slice(-900)));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    expect(serial).toContain('MP_FS_DONE');
    // Host truth: the file is listed by the guest, and its saved body
    // (print(42)) actually ran when imported — bare `42`, not an echo.
    expect(serial).toMatch(/LIST\s+\['mylib\.py'\]/);
    expect(/(^|\r?\n)42(\r?\n|$)/.test(serial)).toBe(true);
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
