import { test, expect } from '@playwright/test';

/**
 * unkernel engine on the Pi board slots — real Linux boot, host truth.
 *
 * attrs.engine='unkernel' must boot the repo-pinned Debian 13.7 aarch64
 * guest in WASM, run an UNMODIFIED Debian CPython + gpiod script, and drive
 * a wired LED model. The proof is the host component state, not a guest
 * "OK" print: the LED's A pin is at 3.3 V and illuminated while the guest
 * holds /dev/gpiochip0 line 17 high. Pyodide and rp4b are untouched.
 *
 * unkernel is a generic aarch64 Linux profile occupying a Pi slot, not an
 * emulated BCM/RP1 SoC — see src/engines/unkernel/README.md.
 */
const BOARDS = [
  { id: 'pi31', type: 'openhw-pi3', family: 'pi3' },
  { id: 'rp4a1', type: 'openhw-rp4a', family: 'rp4a' },
  { id: 'pi51', type: 'openhw-pi5', family: 'pi5' },
];

// Runs verbatim inside the Debian guest. gpiod is Debian's python3-libgpiod,
// not a JS shim. The console write is an immediate serial needle; the LED
// stays high while the process sleeps so host telemetry sees real truth.
const SCRIPT = `import time
import gpiod
from gpiod.line import Direction, Value
open('/dev/console', 'w').write('UNKERNEL_PY_START\\n')
chip = gpiod.Chip('/dev/gpiochip0')
r = chip.request_lines({17: gpiod.LineSettings(direction=Direction.OUTPUT)}, consumer='openhw-e2e')
r.set_value(17, Value.ACTIVE)
assert str(r.get_value(17)) == 'Value.ACTIVE'
open('/dev/console', 'w').write('UNKERNEL_PY_HIGH\\n')
time.sleep(25)
`;

const telemetryOf = (verdict, id) =>
  (verdict.telemetry || []).find((t) => t.id === id)?.details?.state || (verdict.liveOop || {})[id] || {};

async function setup(page, board) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 400)}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text().slice(0, 400)}`);
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.boardProbe, null, { timeout: 60000 });
  const res = await page.evaluate(({ b, script }) => window.OpenHWE2E.setupCircuit({
    components: [
      { id: b.id, type: b.type, attrs: { engine: 'unkernel' }, x: 60, y: 100, w: 190, h: 190 },
      { id: 'led1', type: 'openhw-led', attrs: {}, x: 380, y: 100, w: 130, h: 130 },
    ],
    wires: [
      { from: `${b.id}:17`, to: 'led1:A' },
      { from: `${b.id}:GND.1`, to: 'led1:K' },
    ],
    code: script,
  }), { b: board, script: SCRIPT });
  expect(res.ok).toBe(true);
  await page.waitForTimeout(500);
  return errors;
}

test.use({ viewport: { width: 1280, height: 800 } });
test.setTimeout(180000);

for (const board of BOARDS) {
  test(`${board.id} (${board.family}): unkernel selection boots Debian and lights a host LED via guest gpiod`, async ({ page }) => {
    const errors = await setup(page, board);
    const state = await page.evaluate((id) => window.OpenHWE2E.boardProbe({ ids: [id] }), board.id);
    expect(state.boards[0]).toMatchObject({
      family: board.family, requested: 'unkernel', engine: 'unkernel', wired: true,
    });

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 4000,
      selectTelemetry: ['led1'],
      serialNeedle: 'UNKERNEL_PY_HIGH',
      telemetryMode: 'detail',
    }));
    const serial = String(verdict.serial || '');
    console.log(`${board.id} serial:`, JSON.stringify(serial.slice(0, 1200)));
    console.log(`${board.id} reasons:`, JSON.stringify(verdict.reasons || []));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Real Linux boot (not a fallback): SDK boot lines and the Debian banner
    // came from the kernel's own hvc0 console.
    expect(serial).toContain('Welcome to Debian GNU/Linux 13 (trixie) on unkernel (aarch64)');
    expect(serial).toContain('real Linux guest: CPython 3.13');
    expect(serial).toContain('UNKERNEL_PY_START');
    expect(serial).toContain('UNKERNEL_PY_HIGH');
    expect(serial).not.toContain('BOOT FAILED');
    // Host component truth: the wired LED model sees 3.3 V on A and lights.
    const led = telemetryOf(verdict, 'led1');
    expect(led.illuminated).toBe(true);
    expect(Number(led.brightness || 0)).toBeGreaterThan(0);
    expect(Number(led.analogVoltages?.A ?? 0)).toBeGreaterThan(2);
    await page.evaluate(() => window.OpenHWE2E.stop());
    // UI-side React key warnings from CanvasSceneLayer are owned by another
    // agent; exclude only that known warning, never engine/boot errors.
    const engineErrors = errors.filter((e) => !/unique "key" prop/.test(e));
    expect(engineErrors).toEqual([]);
  });
}

test('Pyodide default is unchanged when attrs.engine is absent', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.boardProbe, null, { timeout: 60000 });
  await page.evaluate(() => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'rp4a1', type: 'openhw-rp4a', attrs: {}, x: 60, y: 100 }],
    wires: [], code: '',
  }));
  const state = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: ['rp4a1'] }));
  expect(state.boards[0]).toMatchObject({ family: 'rp4a', requested: 'pyodide', engine: 'pyodide', wired: true });
});

test('rp4b still resolves to its fixed sbc-emu engine', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.boardProbe, null, { timeout: 60000 });
  await page.evaluate(() => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'rp4b1', type: 'openhw-rp4b', attrs: {}, x: 60, y: 100 }],
    wires: [], code: '',
  }));
  const state = await page.evaluate(() => window.OpenHWE2E.boardProbe({ ids: ['rp4b1'] }));
  expect(state.boards[0]).toMatchObject({ family: 'rp4b', requested: 'sbc-emu', engine: 'sbc-emu', wired: true });
});
