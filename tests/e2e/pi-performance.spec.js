import { test, expect } from '@playwright/test';

/**
 * Pi runner performance regression cells (owner: pi-runner lane).
 *
 * Complements the functional cells (pi-console, pi-all-boards-matrix,
 * pi-full-matrix, board-speed-panel). It measures the boot path and the
 * steady-state guest/wall ratio for every Pi slot/engine while asserting the
 * SAME guest needle + wired host LED truth the functional cells assert:
 *
 *   pi3 / rp4a / pi5  -> Pyodide peripheral model
 *   rp4b              -> sbc-emu AArch64 Linux snapshot
 *   rp4a (unkernel)   -> real Debian guest + gpiod
 *
 * Performance metrics are CDP/UI observations printed per cell (wall ms to
 * the guest needle, guest/wall EMA, Pyodide shim fetch span, main-thread long
 * tasks). The hard assertions stay functional + bounded sanity so a busy
 * machine cannot turn this into a flake; the numbers are the evidence used
 * in matrix.md for the before/after comparison.
 */
const NEEDLE = 'PIP_NEEDLE';
const BOARDS = [
  { family: 'pi3', id: 'pip_pi3', type: 'openhw-pi3', engine: 'pyodide', boardName: 'pi3' },
  { family: 'rp4a', id: 'pip_rp4a', type: 'openhw-rp4a', engine: 'pyodide', boardName: 'pi4' },
  { family: 'pi5', id: 'pip_pi5', type: 'openhw-pi5', engine: 'pyodide', boardName: 'pi5' },
  { family: 'rp4b', id: 'pip_rp4b', type: 'openhw-rp4b', engine: 'sbc-emu' },
  { family: 'unk', id: 'pip_unk', type: 'openhw-rp4a', engine: 'unkernel' },
];

const PY_SKETCH = (boardName) => `
import RPi.GPIO as GPIO
from rpi_sim import board, _bridge
print('PIP_BOARD:' + board.board_info()['board'])
print('${NEEDLE}')
GPIO.setmode(GPIO.BCM)
GPIO.setup(17, GPIO.OUT)
GPIO.output(17, GPIO.HIGH)
def rpi_poll():
    _bridge.clock_set(_bridge.clock_ms() + 20)
`;
const UNK_SKETCH = `import time
import gpiod
from gpiod.line import Direction, Value
open('/dev/console', 'w').write('PIP_BOARD:unkernel\\n')
open('/dev/console', 'w').write('${NEEDLE}\\n')
chip = gpiod.Chip('/dev/gpiochip0')
r = chip.request_lines({17: gpiod.LineSettings(direction=Direction.OUTPUT)}, consumer='pi-perf')
r.set_value(17, Value.ACTIVE)
time.sleep(20)
`;

function scriptFor(b) {
  if (b.engine === 'unkernel') return UNK_SKETCH;
  if (b.engine === 'sbc-emu') return '# rp4b: needle is typed into the guest UART by this cell\n';
  return PY_SKETCH(b.boardName);
}

async function preparePage(page) {
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.__pipLongTasks = [];
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) window.__pipLongTasks.push(Math.round(e.duration));
      }).observe({ entryTypes: ['longtask'] });
    } catch { /* longtask unsupported: metrics remain best-effort */ }
  });
  // Other lanes edit sources while this spec runs. Drop ONLY Vite's reload
  // frames (same rule as pi-console.spec.js), never board/serial traffic.
  await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
    const s = ws.connectToServer();
    s.onMessage((m) => {
      if (/"type":"(update|full-reload)"/.test(String(m))) return;
      ws.send(m);
    });
  });
  await page.route('**/@vite/client*', async (route) => {
    const r = await route.fetch();
    const body = (await r.text()).replaceAll('location.reload()', "console.debug('[pi-performance] suppressed vite reload')");
    await route.fulfill({ response: r, body });
  });
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

const paceOf = (page, id) => page.evaluate((boardId) => {
  const p = (window.__simPaceByBoard || {})[boardId] || {};
  return { ema: p.ema, simMs: p.simMs, winGuestMs: p.winGuestMs, winWallMs: p.winWallMs, mips: p.mips };
}, id);

const stateOf = (verdict, id) =>
  (verdict?.telemetry || []).find((t) => t.id === id)?.details?.state
  || (verdict?.liveOop || {})[id] || {};

test.use({ viewport: { width: 1280, height: 900 } });
test.setTimeout(180000);

for (const b of BOARDS) {
  test(`${b.family}/${b.engine}: guest needle + LED truth, measured boot and pace`, async ({ page }) => {
    const shimTimes = [];
    page.on('response', (r) => {
      if (r.url().includes('/vendor/board-engines/pyodide/py/')) shimTimes.push(Date.now());
    });
    await preparePage(page);
    const setup = await page.evaluate(({ board, code }) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: board.id, type: board.type, attrs: board.engine === 'pyodide' ? {} : { engine: board.engine }, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 420, y: 100 },
      ],
      wires: [
        { from: `${board.id}:17`, to: 'led1:A' },
        { from: 'led1:K', to: `${board.id}:GND.1` },
      ],
      code,
    }), { board: b, code: scriptFor(b) });
    expect(setup.ok, JSON.stringify(setup)).toBe(true);

    const t0 = Date.now();
    const runP = page.evaluate((engine) => window.OpenHWE2E.run({
      // Long enough for the LED model's duty tracker to observe the guest's
      // sustained HIGH after boot (the functional cells use 12-22 s too).
      forMs: engine === 'sbc-emu' ? 30000 : engine === 'unkernel' ? 12000 : 10000,
      selectTelemetry: ['led1'],
      serialNeedle: 'PIP_NEEDLE',
      telemetryMode: 'detail',
    }), b.engine);
    if (b.engine === 'sbc-emu') {
      let typed = null;
      for (let i = 0; i < 60; i += 1) {
        typed = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'pip_rp4b'), `echo ${NEEDLE} > /dev/ttyAMA0\n`);
        if (typed?.ok) break;
        await page.waitForTimeout(250);
      }
      expect(typed?.ok, 'rp4b guest UART accepted the typed needle').toBe(true);
      // Drive the same sysfs GPIO529 (= BCM17) the functional matrix uses,
      // so the host LED assertion is guest truth and not a synthetic state.
      let gpio = null;
      for (let i = 0; i < 60; i += 1) {
        gpio = await page.evaluate((cmd) => window.OpenHWE2E.serialInput(cmd, 'pip_rp4b'),
          `echo 529 > /sys/class/gpio/export 2>/dev/null; echo out > /sys/class/gpio/gpio529/direction; echo 1 > /sys/class/gpio/gpio529/value; cat /sys/class/gpio/gpio529/value > /dev/ttyAMA0\n`);
        if (gpio?.ok) break;
        await page.waitForTimeout(250);
      }
      expect(gpio?.ok, 'rp4b guest exported and drove GPIO17').toBe(true);
      // Keep the guest shell busy so the runner's tick samples the held line
      // (same rule as pi-all-boards-matrix: an idle shell leaves the LED
      // duty tracker stale even though pins.A already reads 3.3 V).
      for (let i = 0; i < 6; i += 1) {
        await page.evaluate(() => window.OpenHWE2E.serialInput(
          'cat /sys/class/gpio/gpio529/value > /dev/null\n', 'pip_rp4b',
        ));
        await page.waitForTimeout(400);
      }
    }
    const verdict = await runP;
    const needleMs = Date.now() - t0;
    const pace = await paceOf(page, b.id);
    const longTasks = await page.evaluate(() => (window.__pipLongTasks || []).slice());
    const shimSpanMs = shimTimes.length > 1 ? shimTimes[shimTimes.length - 1] - shimTimes[0] : null;
    const led = stateOf(verdict, 'led1');

    console.log(`PIP_PERF ${b.family}/${b.engine} ${JSON.stringify({
      needleMs, wallMs: verdict?.wallMs, pass: verdict?.pass, reasons: verdict?.reasons,
      guestWallEma: pace.ema, guestMs: pace.simMs, shimCount: shimTimes.length, shimSpanMs,
      longTasks: longTasks.length, longTaskSumMs: longTasks.reduce((a, c) => a + c, 0),
      ledIlluminated: !!led.illuminated,
    })}`);

    expect(verdict?.ok, JSON.stringify(verdict?.reasons)).toBe(true);
    expect(verdict?.pass, JSON.stringify(verdict?.reasons)).toBe(true);
    const serial = String(verdict?.serial || '');
    expect(serial).toContain(NEEDLE);
    // Host truth: the guest's own GPIO17 write lit the wired LED model.
    expect(led.illuminated, JSON.stringify(led).slice(0, 400)).toBe(true);
    // Boot-to-needle sanity, loose enough for shared CI machines but far below
    // the ~160 s cold Linux boot the sbc-emu snapshot avoids.
    expect(needleMs).toBeLessThan(45000);
    if (b.engine !== 'unkernel') {
      // unkernel reports stage/log, not simTimeMs (no guest instruction clock).
      expect(Number(pace.ema) || 0).toBeGreaterThan(0);
    }
    if (b.engine === 'pyodide') {
      // The 72 immutable shims must be fetched in parallel batches, not as a
      // serial waterfall (before: 316-431 ms; after: 76-100 ms).
      expect(shimTimes.length).toBeGreaterThan(50);
      expect(shimSpanMs).toBeLessThan(300);
    }
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
}
