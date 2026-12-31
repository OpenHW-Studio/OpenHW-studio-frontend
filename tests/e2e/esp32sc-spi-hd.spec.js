import { test, expect } from '@playwright/test';

// Guest GP-SPI slave HD mode (ESP32-S3): the guest sketch configures SPI2
// as an HD slave at the register level (the same MMIO sequence as the
// engine's native bridge proof hd_lanes_qio_round_trip_* in
// sperte/esp32sim/wasm/src/host_bridge.rs), and the runner forwards
// pin-level HD lane frames into it through
// esp32sim_bridge_spi_slave_transfer_hd_lanes (board attr spiHd:1 ->
// Esp32ScRunner.pumpSpiHd): a QIO WRBUF frame (cmd 0x21, addr 2, data
// nibbles D,E,A,D on 4 lanes) must land DE AD at buffer byte addr 2
// (W0 reads 0xadde2211), and the QIO RDBUF frame (0xA2) must return the
// same nibbles lane-packed as MISO [0xDE,0xAD]. Both directions are
// asserted exactly — guest serial W0 readback, never the runner's word
// alone. Backend-compiled sketch (route continues /api/compile), like
// esp32-spi-slaves-chips.spec.js.

const CODE = [
  'void setup(){ Serial.begin(115200); delay(300);',
  ' volatile uint32_t *spi2 = (volatile uint32_t*)0x60024000;',
  ' spi2[0x98/4] = 0x44332211UL;',          // W0 preset
  ' spi2[0xe0/4] = (1UL << 26);',             // SLAVE_MODE
  ' spi2[0x10/4] = (1UL<<31)|(1UL<<30)|(1UL<<29);', // USR_COMMAND|ADDR|DUMMY
  ' spi2[0x14/4] = (7UL<<27)|7UL;',           // 8-bit address, 8 dummy clocks
  ' spi2[0x18/4] = 7UL<<28;',                 // 8-bit command
  ' spi2[0x30/4] = 1UL<<18;',                 // DMA_SLV_SEG_TRANS_EN
  ' Serial.println("HD_SLAVE_UP"); }',
  'void loop(){ volatile uint32_t *spi2 = (volatile uint32_t*)0x60024000;',
  ' uint32_t w0 = spi2[0x98/4];',
  ' char buf[24]; snprintf(buf,sizeof(buf),"HD_W0:%08lx",(unsigned long)w0); Serial.println(buf);',
  ' delay(500); }',
].join('\n');

test.describe('esp32sc S3 GP-SPI slave HD lanes (runner -> guest)', () => {
  test.setTimeout(300000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('SPIHD_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/SPI HD|Esp32ScRunner|slavereg/i.test(t)) {
        workerLines.push(t);
        console.log('SPIHD_CONSOLE:', t.slice(0, 500));
      }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
    await page.waitForTimeout(3000);
  });

  test('QIO WRBUF lands DE AD and RDBUF reads it back lane-packed', async ({ page }) => {
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [{ id: 'board1', type: 'openhw-esp32s3', attrs: { spiHd: '1' }, x: 100, y: 100 }],
      wires: [],
      code: CODE,
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, serialNeedle: 'HD_W0:adde2211', telemetryMode: 'detail', selectTelemetry: ['board1'],
    }));
    console.log('SPIHD_VERDICT:', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serialTail: String(verdict.serial || '').slice(-500),
      boardState: (verdict.telemetry || []).find((t) => t.id === 'board1')?.details?.state,
    }).slice(0, 2000));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    const serial = String(verdict.serial || '');
    expect(serial).toContain('HD_SLAVE_UP');
    expect(serial).toMatch(/HD_W0:adde2211/);
    // Host truth: the runner's own log of the delivered frames.
    const truth = workerLines.find((l) => l.includes('SPI HD host truth') && l.includes('"state":"done"'));
    console.log('SPIHD_TRUTH:', truth);
    expect(truth).toBeTruthy();
    expect(truth).toContain('"wrRc":2');
    expect(truth).toContain('"rdRc":2');
    expect(truth).toContain('"miso":[222,173]');
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* ignore */ }
  });
});
