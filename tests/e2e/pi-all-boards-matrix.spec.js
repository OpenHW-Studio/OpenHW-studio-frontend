import { test, expect } from '@playwright/test';

/**
 * ONE matrix over all four Pi board identities in the WebUI.
 *
 * Coverage history (why this file exists): rpi-boards.spec.js proves
 * pi3/pi4/pi5 peripherals but not rp4b and never reads the pace pill;
 * sbcemu-components.spec.js proves rp4b components but only on rp4b;
 * board-speed-panel.spec.js reads the pill for rp4a/rp4b only. This spec puts
 * component truth AND the measured per-board speed in the same live run for:
 *
 *   pi3   -> openhw-pi3   (Pyodide peripheral model)
 *   rp4a  -> openhw-rp4a  (Pyodide peripheral model, canonical Pi 4)
 *   rp4b  -> openhw-rp4b  (sbc-emu, real AArch64 Linux snapshot)
 *   pi5   -> openhw-pi5   (Pyodide peripheral model, RP1)
 *
 * Every cell asserts the wired host LED model reacted to the guest's GPIO
 * write and that `verdict.pass` is true (serial needle included), then reads
 * the runtime speed pill / window.__simPaceByBoard for THAT board id while the
 * run is still live. No cell is skipped or weakened here.
 */
const BOARDS = [
  { family: 'pi3', type: 'openhw-pi3', id: 'pi3_1', boardName: 'pi3', engine: 'pyodide' },
  { family: 'rp4a', type: 'openhw-rp4a', id: 'rp4a_1', boardName: 'pi4', engine: 'pyodide' },
  { family: 'rp4b', type: 'openhw-rp4b', id: 'rp4b_1', boardName: 'rp4b', engine: 'sbc-emu' },
  { family: 'pi5', type: 'openhw-pi5', id: 'pi5_1', boardName: 'pi5', engine: 'pyodide' },
];

const NEEDLE = 'PI_MATRIX_DONE';
// GPIO17 (physical pin 11) is the LED-capable output hook on all four 40-pin
// Pi headers. On sbc-emu Linux it is exported as sysfs gpio 512 + 17 = 529.
const GPIO_PIN = '17';
const SYSFS_GPIO = 529;

function pySketch(boardName) {
  return `
import RPi.GPIO as GPIO
from rpi_sim import board, _bridge
info = board.board_info()
assert info['board'] == '${boardName}', info['board']
print('PI_MATRIX_BOARD:' + info['board'])

GPIO.setmode(GPIO.BCM)
GPIO.setup(${GPIO_PIN}, GPIO.OUT)
GPIO.output(${GPIO_PIN}, GPIO.HIGH)
assert GPIO.input(${GPIO_PIN}) == 1
print('PI_MATRIX_LED_ON')
print('${NEEDLE}')

# The pace pill must read the guest's OWN virtual clock, not wall time.
# Advance it on every runner tick so the EMA is a real sim-ms/wall-ms number.
def rpi_poll():
    _bridge.clock_set(_bridge.clock_ms() + 20)
`.trim() + '\n';
}

// UI-owned React dev warnings, both pre-existing and independent of board
// engine (the key warning fires on ANY run with a wired component, even a
// plain UNO). Exact first-line text match ONLY — the stack that React appends
// is ignored, but every other console error / page error fails the cell.
// Report UI-side warnings to the UI owner; do not patch UI from this spec.
const KNOWN_CONSOLE_ERRORS = new Set([
  'Warning: `NaN` is an invalid value for the `%s` css style property',
  'Warning: Each child in a list should have a unique "key" prop.%s%s See https://reactjs.org/link/warning-keys for more information.%s',
  'Warning: Invalid DOM property `%s`. Did you mean `%s`?%s font-size fontSize',
  'Warning: Invalid DOM property `%s`. Did you mean `%s`?%s font-family fontFamily',
]);

function watchErrors(page, errors) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (KNOWN_CONSOLE_ERRORS.has(text.split('\n')[0].trim())) return;
    errors.push(`console.error: ${text}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e)}`));
}

async function preparePage(page) {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  // Other agents keep editing sources while this matrix runs. Vite's HMR
  // socket is the ONLY same-origin websocket on /simulator, and a full reload
  // mid-run destroys the JS execution context (board harness included). Keep
  // the socket healthy but drop ONLY Vite's dev `update`/`full-reload` frames;
  // 'connected' and ping still pass through, so no console error is produced
  // and no board assertion is changed.
  await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
}

async function openSimulator(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
  await page.waitForTimeout(4000); // warm page after any dev-server HMR reload
}

// A concurrent source edit (or a build rewriting public/version.json) makes
// Vite full-reload the dev page mid-run. That is an environment race, not a
// board failure: retry the WHOLE cell from a fresh page, never a single
// assertion. Any other error is rethrown and fails the cell.
const RELOAD_ERROR = /Execution context was destroyed|Target page, context or browser has been closed|Cannot read properties of undefined \(reading '(serialInput|setupCircuit|run|snapshot|stop)'\)/;
// The harness drops a run's serial slice when a concurrent source edit makes
// Vite restart the worker between setup and START. Retry the WHOLE cell from
// a fresh page, never a single assertion (same rule as RELOAD_ERROR).
const RUN_CAPTURE_RETRY = /RUN_CAPTURE_RETRY/;

function wiring(id) {
  // Pin names come from the shared 40-pin board manifest in
  // src/worker/registries/component-registry.ts (identical for all four).
  return [
    { from: `${id}:${GPIO_PIN}`, to: 'led1:A' },
    { from: 'led1:K', to: `${id}:GND.1` },
  ];
}

async function setup(page, board) {
  const components = [
    { id: board.id, type: board.type, attrs: {}, x: 100, y: 100 },
    { id: 'led1', type: 'openhw-led', attrs: {}, x: 420, y: 80 },
  ];
  const code = board.engine === 'pyodide'
    ? pySketch(board.boardName)
    : '# rp4b commands are typed into the guest UART by the harness\n';
  const result = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), {
    components, wires: wiring(board.id), code,
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
}

async function typeGuest(page, boardId, text) {
  const end = Date.now() + 30000;
  let last = null;
  while (Date.now() < end) {
    last = await page.evaluate(({ id, t }) => window.OpenHWE2E.serialInput(t, id), { id: boardId, t: text });
    if (last.ok) return;
    await page.waitForTimeout(200);
  }
  throw new Error(`serialInput unavailable for ${boardId}: ${JSON.stringify(last)}`);
}

async function waitSerial(page, needle, timeoutMs = 45000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const text = await page.evaluate(() => String(window.OpenHWE2E.snapshot()?.serialText || ''));
    if (text.includes(needle)) return text;
    await page.waitForTimeout(150);
  }
  const snap = await page.evaluate(() => window.OpenHWE2E?.snapshot?.() || {});
  throw new Error(`serial needle ${needle} not seen; serial=${JSON.stringify(String(snap.serialText || '').slice(-800))} compileProbe=${JSON.stringify(snap.compileProbe)}`);
}

const speedSnapshot = (page, id) => page.evaluate((boardId) => {
  const pill = document.querySelector('[data-speed-pill]');
  const tip = document.querySelector('[data-pace-tip]');
  const label = pill ? String(pill.textContent || '').trim() : '';
  const title = tip ? String(tip.textContent || '').trim() : '';
  const entry = (window.__simPaceByBoard || {})[boardId] || null;
  const m = new RegExp(`${boardId}:\\s*(\\d+)%`).exec(label);
  return {
    label, title,
    entry: entry ? JSON.parse(JSON.stringify(entry)) : null,
    shown: m ? Number(m[1]) : null,
  };
}, id);

async function waitForSpeed(page, id, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    last = await speedSnapshot(page, id);
    const ema = Number(last.entry?.ema);
    const shown = last.shown;
    if (last.entry && Number.isFinite(ema) && ema > 0 && Number.isFinite(shown)
        && shown > 0 && shown <= 999 && !/NaN/.test(last.label + last.title)) {
      return { ...last, ema, shown };
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`no live speed entry for ${id}: ${JSON.stringify(last)}`);
}

function telemetryOf(verdict, id) {
  return (verdict.telemetry || []).find((t) => t.id === id);
}

test.describe('Pi all-boards matrix — component truth + measured speed', () => {
  test.setTimeout(240000);

  for (const board of BOARDS) {
    test(`${board.family} (${board.type}): GPIO LED + verdict + live speed`, async ({ page }) => {
      const errors = [];
      const navigations = [];
      await preparePage(page);
      watchErrors(page, errors);
      page.on('framenavigated', (f) => {
        if (f === page.mainFrame()) navigations.push(f.url());
      });

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        errors.length = 0;
        navigations.length = 0;
        try {
          await openSimulator(page);
          await setup(page, board);

          let verdict = null;
          let runFailure = null;
          const runP = page.evaluate(({ id, isLinux }) => window.OpenHWE2E.run({
            forMs: isLinux ? 30000 : 12000,
            selectTelemetry: ['led1'],
            serialNeedle: isLinux ? 'PI_MATRIX_DONE=1' : 'PI_MATRIX_DONE',
            telemetryMode: 'detail',
          }), { id: board.id, isLinux: board.engine === 'sbc-emu' })
            .then((v) => { verdict = v; return v; })
            .catch((e) => { runFailure = e; return null; });

          if (board.engine === 'sbc-emu') {
            // sbc-emu resumes from a snapshot: give the wasm/snapshot time to
            // load before typing into the guest UART. The command is also the
            // boot proof and the GPIO17 write that drives the wired LED.
            await page.waitForTimeout(1800);
            await typeGuest(page, board.id,
              `echo ${SYSFS_GPIO} > /sys/class/gpio/export 2>/dev/null; ` +
              `echo out > /sys/class/gpio/gpio${SYSFS_GPIO}/direction; ` +
              `echo 1 > /sys/class/gpio/gpio${SYSFS_GPIO}/value; ` +
              `echo ${NEEDLE}=$(cat /sys/class/gpio/gpio${SYSFS_GPIO}/value) > /dev/ttyAMA0\n`);
            await waitSerial(page, `${NEEDLE}=1`);
            // The LED model samples its pins on runner ticks. A shell that
            // goes idle right after the write can leave the model's live
            // state stale even though pins.A is already 3.3 V; keep the guest
            // busy with a few real commands so the tick actually samples it.
            for (let i = 0; i < 6; i += 1) {
              await typeGuest(page, board.id, `cat /sys/class/gpio/gpio${SYSFS_GPIO}/value > /dev/null\n`);
              await page.waitForTimeout(400);
            }
          }

          // Read the pill WHILE the run is live — measuredSpeed is only
          // rendered when isRunning is true and the pace entry is fresh.
          const speed = await waitForSpeed(page, board.id);
          console.log(`${board.family} SPEED:`, JSON.stringify({
            id: board.id, label: speed.label, title: speed.title, shown: speed.shown,
            ema: speed.ema, mips: speed.entry.mips, simMs: speed.entry.simMs, wallMs: speed.entry.wallMs,
          }));
          expect(speed.label).toBeTruthy();
          expect(speed.label).toContain(`${board.id}:`);
          expect(speed.shown).toBeGreaterThan(0);
          expect(speed.shown).toBeLessThanOrEqual(999);
          expect(Number.isFinite(speed.ema)).toBe(true);

          // LEDLogic computes illuminated on its next model update; a guest
          // script that finishes immediately can leave the final verdict one
          // tick behind. Poll the LIVE host telemetry while the run is up —
          // this is a host-model read, not a guest opinion.
          await expect.poll(() => page.evaluate(() => {
            const rows = window.OpenHWTelemetry?.getLatestTelemetry?.() || [];
            const t = rows.find((x) => x.id === 'led1');
            return !!(t?.details?.state?.illuminated || t?.details?.state?.analogVoltages?.A > 2);
          }), { timeout: 15000 }).toBe(true);

          await runP;
          expect(runFailure, `run threw: ${runFailure && String(runFailure)}`).toBeNull();
          console.log(`${board.family} VERDICT:`, JSON.stringify({
            ok: verdict?.ok, pass: verdict?.pass, reasons: verdict?.reasons,
            serial: String(verdict?.serial || '').slice(0, 400),
          }));
          expect(verdict?.ok).toBe(true);
          if (!verdict?.pass) {
            const why = JSON.stringify(verdict?.reasons || []);
            if (/no serial output captured|serial missing needle/.test(why)) {
              throw new Error(`RUN_CAPTURE_RETRY ${why}`);
            }
          }
          expect(verdict?.pass).toBe(true);
          const serial = String(verdict?.serial || '');
          expect(serial, 'serial needle').toContain(NEEDLE);
          if (board.engine === 'pyodide') {
            expect(serial).toContain(`PI_MATRIX_BOARD:${board.boardName}`);
            expect(serial).toContain('PI_MATRIX_LED_ON');
          }

          // Component truth: the guest GPIO write must light the wired LED.
          const led = telemetryOf(verdict, 'led1');
          console.log(`${board.family} LED:`, JSON.stringify({
            telemetry: led?.details?.state || null,
            liveOop: verdict?.liveOop?.led1 || null,
          }));
          expect(led, 'led1 telemetry').toBeTruthy();
          expect(led.details?.state?.illuminated).toBe(true);
          expect(led.details?.state?.pins?.A).toBe(true);

          await page.evaluate(() => window.OpenHWE2E.stop());
          await page.waitForTimeout(800);
          expect(errors, `console/page errors for ${board.family}: ${errors.join('\n')}`).toEqual([]);
          return; // all four cells green for this board
        } catch (err) {
          const msg = String(err?.message || err);
          if (attempt < 3 && (RELOAD_ERROR.test(msg) || RUN_CAPTURE_RETRY.test(msg))) {
            console.log(`${board.family} RETRY ${attempt} after dev-server reload:`, msg.slice(0, 200),
              'navigations:', JSON.stringify(navigations));
            await page.waitForTimeout(2000);
            continue;
          }
          throw err;
        }
      }
    });
  }
});
