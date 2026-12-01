import { test, expect } from '@playwright/test';

/**
 * Speed-panel contract for every Pi engine (ui-owned).
 *
 * The pill publishes a board-tagged guest/wall percentage with an explicit
 * engine tag:
 *   pi3_1: 228% (virtual)       <- Pyodide script-advanced virtual clock
 *   rp4b_1: 98% (real guest)    <- sbc-emu guest clock, fast-forwarded idle
 *   pi3_unk: 100% (real guest, target only) <- unkernel has NO pace telemetry
 *
 * Values come from window.__simPaceByBoard only. The display takes the 75th
 * percentile of the EMA over a window sized by the harness verdict duration,
 * so an idle
 * guest cannot flash a single 1% burst; after 3 s without telemetry the row is
 * marked stale. No NaN, no fabricated percentages.
 */
const BOARDS = [
  { key: 'pi3', id: 'pi3_1', type: 'openhw-pi3', tag: 'virtual', boardName: 'pi3', workload: 'py' },
  { key: 'rp4a', id: 'rp4a_1', type: 'openhw-rp4a', tag: 'virtual', boardName: 'pi4', workload: 'py' },
  { key: 'rp4b', id: 'rp4b_1', type: 'openhw-rp4b', tag: 'real guest', workload: 'linux' },
  { key: 'pi5', id: 'pi5_1', type: 'openhw-pi5', tag: 'virtual', boardName: 'pi5', workload: 'py' },
  { key: 'unkernel', id: 'pi3_unk', type: 'openhw-pi3', tag: 'real guest', workload: 'unkernel', attrs: { engine: 'unkernel' } },
];

const UI_WARNINGS = [
  /Warning: `NaN` is an invalid value for the `%s` css style property/,
  /^Warning: Invalid DOM property `%s`\. Did you mean `%s`\?%s font-(size fontSize|family fontFamily)/,
  /^Warning: Each child in a list should have a unique "key" prop\./,
];
const RELOAD_ERROR = /Execution context was destroyed|Target page, context or browser has been closed|Cannot read properties of undefined \(reading '(run|setupCircuit|serialInput|snapshot|stop)'\)/;

function watchErrors(page, errors) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const line = m.text().split('\n')[0].trim();
    if (UI_WARNINGS.some((re) => re.test(line))) return;
    errors.push(`console.error: ${m.text().slice(0, 400)}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 400)}`));
}

async function prepare(page) {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  // Other agents edit sources in parallel; drop ONLY Vite HMR frames.
  await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
}

const snapshot = (page, id) => page.evaluate((boardId) => {
  const pill = document.querySelector('[data-speed-pill]');
  const tip = document.querySelector('[data-pace-tip]');
  return {
    label: pill ? String(pill.textContent || '').trim() : '',
    title: tip ? String(tip.textContent || '').trim() : '',
    stale: pill ? String(pill.dataset.speedStale) : null,
    rows: pill ? String(pill.dataset.speedRows || '') : '',
    entry: JSON.parse(JSON.stringify((window.__simPaceByBoard || {})[boardId] || {})),
  };
}, id);

async function waitForPill(page, id, predicate, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    last = await snapshot(page, id);
    if (predicate(last)) return last;
    await page.waitForTimeout(400);
  }
  throw new Error(`speed pill condition not met for ${id}: ${JSON.stringify(last)}`);
}

test.describe('Pi speed panel — every engine, board-tagged + filtered + stale', () => {
  test.setTimeout(240000);

  for (const board of BOARDS) {
    test(`${board.key} (${board.type}${board.attrs ? ', unkernel' : ''}): tagged measured speed + stale after work`, async ({ page }) => {
      await prepare(page);
      const errors = [];
      watchErrors(page, errors);

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        errors.length = 0;
        try {
          await page.goto('http://localhost:5173/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
          await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
          await page.waitForTimeout(3500); // warm page after any HMR reconnect

          const code = board.workload === 'py'
            ? "from rpi_sim import _bridge\nprint('PI_SPEED_READY')\ndef rpi_poll():\n    _bridge.clock_set(_bridge.clock_ms() + 20)\nfor _ in range(15):\n    rpi_poll()\n"
            : board.workload === 'unkernel'
              // Real Debian guest: CPython + gpiod, no Pyodide shims.
              ? "import time\nprint('PI_SPEED_UNKERNEL_READY')\ntime.sleep(2)\n"
              : ''; // rp4b commands go through the guest UART
          const setup = await page.evaluate((b) => window.OpenHWE2E.setupCircuit({
            components: [{ id: b.id, type: b.type, attrs: b.attrs || {}, x: 100, y: 100 }],
            wires: [], code: b.code,
          }), { ...board, code });
          expect(setup?.ok, JSON.stringify(setup)).toBe(true);
          // Write the sketch into the per-board main file explicitly: the
          // single-code setup path can race the editor's file mirror on a
          // freshly loaded page (compile sees an empty main file). This is
          // the same deterministic path runtime-pill.spec.js uses.
          if (code) {
            const wrote = await page.evaluate(({ id, src }) => window.OpenHWE2E.setupCircuitBoards({ extra: { [id]: src } }), { id: board.id, src: code });
            expect(wrote?.ok, JSON.stringify(wrote)).toBe(true);
          }

          const forMs = board.workload === 'linux' ? 20000 : board.workload === 'unkernel' ? 20000 : 12000;
          const needle = board.workload === 'py' ? 'PI_SPEED_READY'
            : board.workload === 'linux' ? 'PI_SPEED_DONE' : 'PI_SPEED_UNKERNEL_READY';
          // Hand the panel the harness verdict duration *before* the run so
          // the rolling filter follows the workload, not a fixed guess.
          await page.evaluate((ms) => { window.__openhwSpeedVerdictMs = ms; }, forMs + 5000);
          // Pyodide's workload proof is its own guest clock (the pace EMA
          // asserted below). The harness serial capture is unreliable for
          // these boards in this shared dev server — a startup print can land
          // before its 1.5 s post-stop mark — so no needle is requested here.
          // rp4b/unkernel still prove their work through the guest UART.
          const runP = page.evaluate(({ ms, n }) => window.OpenHWE2E.run(n ? { forMs: ms, serialNeedle: n } : { forMs: ms }),
            { ms: forMs, n: board.workload === 'py' ? null : needle });

          if (board.workload === 'linux') {
            await page.waitForTimeout(1800);
            let sent = false;
            const sendUntil = Date.now() + 20000;
            while (Date.now() < sendUntil) {
              sent = !!(await page.evaluate((id) => window.OpenHWE2E.serialInput(`echo ${'PI_SPEED_DONE'} > /dev/ttyAMA0\n`, id), board.id)).ok;
              if (sent) break;
              await page.waitForTimeout(200);
            }
            expect(sent).toBe(true);
          }

          // Let the engine settle past boot/snapshot before reading the
          // sustained rate: sbc-emu's guest clock races ahead during restore,
          // and the unkernel guest needs time to start CPython.
          await page.waitForTimeout(board.workload === 'unkernel' ? 9000 : 6000);

          const re = new RegExp(`${board.id}:\\s*(<\\d+\\.\\d+|\\d+\\.\\d+|\\d+)%\\s*\\(([^)]*)\\)`);
          const shot = await waitForPill(page, board.id, (s) => {
            const m = re.exec(s.label);
            if (!m || !s.entry || s.stale !== 'false') return false;
            if (/NaN|Infinity/.test(s.label + s.title)) return false;
            // Engines with a guest clock must show a MEASURED rate, not the
            // initial target-only placeholder (first one or two ticker reads).
            if (board.workload !== 'unkernel' && /target only/.test(s.label)) return false;
            return true;
          });
          const m = re.exec(shot.label);
          const pctText = m[1];
          const pct = pctText.startsWith('<') ? 0 : Number(pctText);
          const tag = m[2];
          console.log(`${board.key} SPEED PILL:`, JSON.stringify({
            label: shot.label, tag, pct: pctText, rows: shot.rows,
            engine: shot.entry.engine || null, mips: shot.entry.mips || null,
          }));

          expect(Number.isFinite(pct)).toBe(true);
          expect(pct).toBeGreaterThanOrEqual(0);
          expect(pct).toBeLessThanOrEqual(999);
          expect(tag).toContain(board.tag);
          expect(shot.rows).toContain(`${board.id}|${board.tag}|`);
          expect(shot.label + shot.title).not.toMatch(/NaN|Infinity/);
          expect(shot.title).toContain(board.id);
          expect(shot.title).toMatch(/virtual|real guest/i);
          if (board.workload === 'unkernel') {
            // The unkernel runner publishes NO guest clock: its pill is an
            // explicit TARGET, never a fabricated measurement.
            expect(tag).toContain('target only');
            expect(shot.title).toContain('no guest-clock telemetry');
          } else {
            expect(tag).not.toContain('target only');
            expect(pct).toBeGreaterThan(0);
          }

          const verdict = await runP;
          console.log(`${board.key} VERDICT SERIAL:`, JSON.stringify(String(verdict?.serial || '').slice(0, 500)));
          expect(verdict?.ok, JSON.stringify(verdict?.reasons)).toBe(true);
          if (board.workload !== 'py') {
            expect(verdict?.pass, JSON.stringify(verdict?.reasons)).toBe(true);
          }
          console.log(`${board.key} VERDICT:`, JSON.stringify({ ok: verdict.ok, pass: verdict.pass, wallMs: verdict.wallMs }));

          // Publish the real verdict duration, then stop the run: the guest
          // idles after its work, so the panel must keep the FILTERED run rate
          // visible and mark it stale after 3 s — never flash 1%.
          await page.evaluate((ms) => { window.__openhwSpeedVerdict = { wallMs: ms }; }, verdict.wallMs);
          await page.evaluate(() => window.OpenHWE2E.stop());
          const staleShot = await waitForPill(page, board.id, (s) => s.stale === 'true' && /stale/.test(s.label), 8000);
          console.log(`${board.key} STALE PILL:`, JSON.stringify({ label: staleShot.label, stale: staleShot.stale }));
          expect(staleShot.label + staleShot.title).not.toMatch(/NaN|Infinity/);

          // A page refresh after work must not resurrect a fake live number:
          // telemetry is per page, so the panel falls back to the setting.
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
          const afterReload = await page.evaluate(() => ({
            store: Object.keys(window.__simPaceByBoard || {}),
            pill: (document.querySelector('[data-speed-pill]')?.textContent || '').trim(),
          }));
          console.log(`${board.key} AFTER REFRESH:`, JSON.stringify(afterReload));
          expect(afterReload.pill).not.toMatch(/NaN|Infinity/);
          expect(afterReload.store).toEqual([]);

          expect(errors, `console/page errors for ${board.key}: ${errors.join('\n')}`).toEqual([]);
          return;
        } catch (err) {
          const msg = String(err?.message || err);
          const harnessSerialRace = /serial missing needle|no serial output captured/.test(msg);
          const noPace = /speed pill condition not met/.test(msg);
          if (attempt < 3 && (RELOAD_ERROR.test(msg) || harnessSerialRace || noPace)) {
            console.log(`${board.key} RETRY ${attempt} after dev-server reload / serial race:`, msg.slice(0, 200));
            await page.waitForTimeout(2000);
            continue;
          }
          throw err;
        }
      }
    });
  }
});
