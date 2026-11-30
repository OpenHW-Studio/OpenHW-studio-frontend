import { test, expect } from '@playwright/test';

/**
 * Left/runtime speed panel: measured pace must be a real, per-board number.
 *
 * The pill reads window.__simPaceByBoard (sim ms per wall ms, EMA), which the
 * board runners publish from their OWN guest clock — not from wall time — so
 * a slow board can never claim 100%. The visible label now carries the board
 * instance id; the hover tooltip adds guest/wall totals and MIPS when the
 * engine exposes an instruction counter (sbc-emu does).
 */
const panelSnapshot = async (page) => page.evaluate(() => {
  const pill = document.querySelector('[data-speed-pill]');
  const tip = document.querySelector('[data-pace-tip]');
  return {
    label: pill ? String(pill.textContent || '').trim() : '',
    title: tip ? String(tip.textContent || '').trim() : '',
    store: JSON.parse(JSON.stringify(window.__simPaceByBoard || {})),
  };
});

async function waitForSpeed(page, boardId, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  const samples = [];
  let last = null;
  while (Date.now() < end) {
    last = await panelSnapshot(page);
    const entry = last.store[boardId];
    const shown = new RegExp(`${boardId}:\\s*(\\d+)%`).exec(last.label);
    const target = /target (\d+)%/.exec(last.title);
    const speed = target ? Number(target[1]) / 100 : 1;
    const ema = Number(entry?.ema);
    const expected = Number.isFinite(ema) && speed > 0
      ? Math.max(0, Math.round((ema / speed) * 100)) : null;
    // sbc-emu resumes from a snapshot: its guest clock races ahead during
    // boot, so the EMA takes a few seconds to converge. Only compare the
    // pill against a settled sample, never against a boot transient.
    const prev = samples[samples.length - 1];
    const stable = prev && Number.isFinite(ema) && prev.ema > 0
      && Math.abs(ema - prev.ema) <= Math.max(0.04, prev.ema * 0.06);
    if (shown && Number(shown[1]) > 0 && expected !== null && stable) {
      return { ...last, shown: Number(shown[1]), expected, entry };
    }
    if (Number.isFinite(ema)) samples.push({ ema, at: Date.now() });
    await page.waitForTimeout(500);
  }
  throw new Error(`no stable speed entry for ${boardId}: ${JSON.stringify(last)} / ${JSON.stringify(samples.slice(-6))}`);
}

test.describe('runtime speed panel (per-board guest pace)', () => {
  test.setTimeout(180000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  for (const board of [{ type: 'openhw-rp4a', id: 'rp4a1' }, { type: 'openhw-rp4b', id: 'rp4b1' }]) {
    test(`${board.type}: panel shows a correct non-empty speed entry`, async ({ page }) => {
      const errors = [];
      // UI-owned (CanvasSceneLayer.jsx) React dev warning fires on ANY run,
      // including plain UNO — out of scope for this cell. Filter only that
      // exact warning; every other console error/page error still fails.
      const knownUiWarning = /Warning: `NaN` is an invalid value for the `%s` css style property/;
      page.on('console', (m) => { if (m.type() === 'error' && !knownUiWarning.test(m.text())) errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      await page.waitForTimeout(5000);

      const isPy = board.type === 'openhw-rp4a';
      const code = isPy
        ? "from rpi_sim import _bridge\nprint('RPI_SPEED_READY')\ndef rpi_poll():\n    _bridge.clock_set(_bridge.clock_ms() + 20)\n"
        : '# rp4b commands are typed into the guest UART by the harness\n';
      let setup = null;
      for (let attempt = 0; attempt < 3 && !setup?.ok; attempt += 1) {
        try {
          await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
          setup = await page.evaluate(({ type, id, py }) => window.OpenHWE2E.setupCircuit({
            components: [{ id, type, attrs: {}, x: 100, y: 100 }],
            wires: [],
            code: py,
          }), { type: board.type, id: board.id, py: code });
        } catch {
          // A dev-server HMR reload can drop the harness between waits.
          await page.waitForTimeout(1500);
        }
      }
      expect(setup?.ok).toBe(true);

      let runP;
      if (isPy) {
        runP = page.evaluate(() => window.OpenHWE2E.run({ forMs: 10000, serialNeedle: 'RPI_SPEED_READY' }));
      } else {
        runP = page.evaluate(() => window.OpenHWE2E.run({ forMs: 24000, serialNeedle: 'RP4B_SPEED_OK' }));
        // Snapshot boot takes a moment; the guest shell does not reprint its
        // prompt, so the first command is also the boot/liveness proof.
        await page.waitForTimeout(1800);
        const needleAt = Date.now() + 20000;
        let inputOk = false;
        while (Date.now() < needleAt) {
          inputOk = !!(await page.evaluate((id) => window.OpenHWE2E.serialInput('echo RP4B_SPEED_OK > /dev/ttyAMA0\n', id), board.id)).ok;
          if (inputOk) break;
          await page.waitForTimeout(200);
        }
        expect(inputOk).toBe(true);
        const seenAt = Date.now() + 20000;
        let seen = '';
        while (Date.now() < seenAt) {
          seen = await page.evaluate(() => String(window.OpenHWE2E.snapshot()?.serialText || ''));
          if (seen.includes('RP4B_SPEED_OK')) break;
          await page.waitForTimeout(100);
        }
        expect(seen).toContain('RP4B_SPEED_OK');
      }

      const shot = await waitForSpeed(page, board.id);
      console.log(`${board.type} SPEED PANEL:`, JSON.stringify({
        label: shot.label, title: shot.title, shown: shot.shown, expected: shot.expected,
        ema: shot.entry.ema, mips: shot.entry.mips,
      }));
      expect(shot.label).toContain(`${board.id}:`);
      expect(shot.shown).toBeGreaterThan(0);
      // The pill updates on a 250 ms tick while the EMA is refreshed at
      // ~30 fps; a guest coming out of boot/snapshot can still drift a few
      // percent between the two reads. Compare the SAME store EMA the pill
      // renders, with a 15% relative / 20-point absolute tolerance.
      expect(Math.abs(shot.shown - shot.expected)).toBeLessThanOrEqual(Math.max(20, shot.expected * 0.15));
      if (!isPy) expect(shot.title).toContain('MIPS');

      const verdict = await runP;
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(1000);
      expect(errors, `console/page errors: ${errors.join('\n')}`).toEqual([]);
    });
  }
});
