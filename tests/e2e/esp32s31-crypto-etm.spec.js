import { test, expect } from '@playwright/test';

// ESP32-S31 crypto KAT + ETM host cells on the committed FIXEDBIN v3
// firmware (public/firmware/esp32s31-crypto-etm-flash.bin, sha256
// 09d0b22d...; build recipe, header citations and Node probe in
// esp32s31-crypto-etm-NOTICE.txt next to it). One boot asserts:
//   - mbedTLS/TF-PSA known answers on serial (same vectors as
//     esp32-crypto-chips.spec.js): SHA-256("abc"), AES-128 ECB FIPS-197,
//     CRC32("123456789") — exact digests, never the dispatch path;
//   - ETM_PIN_PRE:0 -> ETM_READY -> ETM_PIN:1 (TG0 alarm event 73 ->
//     ETM ch0 -> GPIO set task 1 on GPIO0; set task so the host truth is
//     steady-state, the esp32c6-etm.spec.js rationale);
//   - carried-over v2 GPIO5 heartbeat (S31_GPIO_TICK GPIO5=1 in tail).
// Host truth, never serial alone: led1 on GPIO5 (v2 wiring) and led2 on
// GPIO0 (lit only by the ETM task — firmware never writes GPIO0's output
// after driving it LOW) must both read lit in component telemetry.
// Serial text is console-mirrored (mask=2 doubles lines and chunk splits
// can interleave the copies), so digest checks also accept the
// whitespace-stripped text; the hex itself must match exactly.
const custom = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
const isLit = (c) => Boolean(c.glow)
  || Number(c.brightness ?? 0) > 0
  || parseFloat(String(c.current ?? '0')) > 0
  || /^(dim|on|bright|lit)$/i.test(String(c.status || ''));

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('S31CE_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('S31CE_CONSOLE:', t.slice(0, 350));
  });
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

test.describe('esp32s31 crypto KATs + ETM timer->GPIO (FIXEDBIN v3)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('SHA-256/AES-128/CRC32 digests + ETM-driven GPIO0 LED host truth', async ({ page }) => {
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: 'openhw-esp32s31', attrs: { firmware: '/firmware/esp32s31-crypto-etm-flash.bin' }, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
        { id: 'led2', type: 'openhw-led', attrs: {}, x: 430, y: 210 },
      ],
      wires: [
        { from: 'board1:GPIO5', to: 'led1:A' }, { from: 'board1:GND.1', to: 'led1:K' },
        { from: 'board1:GPIO0', to: 'led2:A' }, { from: 'board1:GND.1', to: 'led2:K' },
      ],
      code: '// fixed S31 crypto+etm firmware (FIXEDBIN)',
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'ETM_PIN:1', telemetryMode: 'detail',
      selectTelemetry: ['led1', 'led2'],
    }));
    console.log('S31CE_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-300),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    const all = `${tail}\n${String(verdict.serial || '')}`;
    const flat = all.replace(/\s+/g, '');
    console.log('S31CE_SERIAL', flat.slice(0, 1200));
    expect(String(verdict.serial || '')).toContain('ESP-ROM:esp32s31-20251218');
    // Exact known answers (virt-3 crypto spec vectors, verbatim).
    const hasDigest = (d) => all.toLowerCase().includes(d) || flat.toLowerCase().includes(d);
    expect(hasDigest('esp_sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')).toBe(true);
    expect(hasDigest('esp_aes128:69c4e0d86a7b0430d8cdb78070b4c55a')).toBe(true);
    expect(all.toUpperCase()).toContain('ESP_CRC32:CBF43926');
    // ETM sequence markers: pin observed LOW before wiring, READY, then HIGH.
    expect(all).toContain('ETM_PIN_PRE:0');
    expect(all).toContain('ETM_READY');
    expect(all).toContain('ETM_PIN:1');
    expect(tail).toContain('S31_GPIO_TICK GPIO5=1');
    const led1 = custom(verdict, 'led1');
    const led2 = custom(verdict, 'led2');
    console.log('S31CE_LED1', JSON.stringify(led1));
    console.log('S31CE_LED2', JSON.stringify(led2));
    // Host truth: GPIO5 LED lit by the drained HIGH edge (v2 cell), and
    // GPIO0 LED lit only via the TG0-alarm -> ETM ch0 -> GPIO set task.
    expect(isLit(led1)).toBe(true);
    expect(isLit(led2)).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });
});
