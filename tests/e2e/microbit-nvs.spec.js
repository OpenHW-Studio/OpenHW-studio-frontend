import { test, expect } from '@playwright/test';

// micro:bit v2 NVS cell — GREEN: owner-built nvs_nrf.bin programs flash
// through NVMC (AND-only) and reads back the persisted word.
// Owner firmware `blinky/nvs_nrf.c` (compiled with the documented xpack
// GCC flags to `blinky/nvs_nrf.bin`, md5 43ec3cf2f0cc32d57f9045dc83e33063)
// erases page 0x70000 with NVMC.EEN, programs 0xCAFEBABE with NVMC.WEN,
// then reads it back. The runner publishes the same flash word from the
// engine as host truth, so the cell proves persistence outside the guest.
test.describe('micro:bit v2 NVS (NVMC flash persistence)', () => {
  test.setTimeout(240000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('flash page erase -> write -> readback roundtrips magic', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    // The harness installs window.OpenHWE2E asynchronously; a fixed wait
    // races on a loaded host ("Cannot read properties of undefined
    // (reading 'setupCircuit')"). Wait for it explicitly.
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: { firmware: '/firmware/microbit/nvs_nrf.bin' }, x: 100, y: 100 },
      ],
      wires: [],
      code: '',
    }));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 20000, serialNeedle: 'MB_NVS:', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('MB NVS serial:', (verdict.serial || '').slice(0, 200));
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('MB_NVS:CAFEBABE');
    const mb = (verdict.liveOop || {}).mb1 || {};
    console.log('MB NVS liveOop:', JSON.stringify(mb).slice(0, 800));
    const word = mb.nvsFlashWord || [];
    console.log('MB NVS host flash word:', JSON.stringify(word));
    expect(word).toEqual([0xbe, 0xba, 0xfe, 0xca]); // LE 0xCAFEBABE
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
