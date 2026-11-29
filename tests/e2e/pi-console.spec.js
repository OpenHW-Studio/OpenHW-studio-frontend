import { test, expect } from '@playwright/test';

/**
 * Two fixes, proved in a real browser:
 *   1. Hovering any canvas pin dot must not throw `setHoveredPin is not
 *      defined` (the setter had been omitted from the scene-comp ctx).
 *   2. Every placed Pi board (pi3 / rp4a / pi5 / rp4b) gets its own tab in
 *      the simulation console showing that board's guest serial output,
 *      regardless of which engine (Pyodide / sbc-emu) produced it.
 */
const BOARDS = [
  { type: 'openhw-pi3', family: 'pi3', engine: 'pyodide' },
  { type: 'openhw-rp4a', family: 'rp4a', engine: 'pyodide' },
  { type: 'openhw-pi5', family: 'pi5', engine: 'pyodide' },
  { type: 'openhw-rp4b', family: 'rp4b', engine: 'sbc-emu' },
];

function captureErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${String(err.message || err).slice(0, 400)}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text().slice(0, 400)}`);
  });
  return errors;
}

async function gotoSimulator(page) {
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

test.describe('Pi console + pin hover regression', () => {
  // Run with --workers=1 (AGENTS.md); no in-file serial mode so a single
  // failing board still leaves the other boards' evidence in the report.
  test.setTimeout(180000);
  test.use({ viewport: { width: 1280, height: 900 } });

  test('hovering canvas pins produces ZERO page/console errors', async ({ page }) => {
    const errors = captureErrors(page);
    await gotoSimulator(page);
    const res = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'pi1', type: 'openhw-pi3', attrs: {}, x: 80, y: 100, w: 170, h: 170 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 380, y: 140 },
      ],
      wires: [],
      code: '',
    }));
    expect(res.ok).toBe(true);
    const pins = page.locator('[id^="pin-dot-"]');
    await expect.poll(() => pins.count()).toBeGreaterThan(5);

    const count = await pins.count();
    const hovered = [];
    for (let i = 0; i < Math.min(count, 24); i += 1) {
      const pin = pins.nth(i);
      const id = await pin.getAttribute('id');
      await pin.hover();
      await page.waitForTimeout(40);
      await page.mouse.move(900, 700); // trigger onMouseLeave as well
      hovered.push(id);
    }
    // The hover handler must actually have run (label div is rendered only
    // when hoveredPin state was set by the fixed setter).
    const pin = pins.first();
    await pin.hover();
    await expect(pin.locator('div').first()).toBeVisible();
    await page.mouse.move(900, 700);

    console.log(`HOVERED_PINS=${hovered.length}`, JSON.stringify(hovered.slice(0, 8)));
    console.log(`HOVER_ERROR_COUNT=${errors.length}`, JSON.stringify(errors));
    expect(errors).toEqual([]);
  });

  for (const b of BOARDS) {
    test(`${b.family} (${b.engine}): Pi terminal tab shows the guest serial needle`, async ({ page }) => {
      const errors = captureErrors(page);
      await gotoSimulator(page);
      const needle = `PI_CONSOLE_NEEDLE_${b.family.toUpperCase()}`;
      const code = b.engine === 'sbc-emu'
        ? `# rp4b needle is typed into the guest UART by this spec\n`
        : `print('${needle}')\n`;
      const setup = await page.evaluate(({ type, code }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'pi1', type, attrs: { env: 'micropython' }, x: 120, y: 120, w: 170, h: 170 }],
        wires: [],
        code,
      }), { type: b.type, code });
      expect(setup.ok).toBe(true);
      // Let the React commit (and the code→active-file mirror) settle before
      // the worker compiles; otherwise a run can start on an empty sketch.
      await page.waitForTimeout(800);

      // Open the console and select the per-board terminal BEFORE the run,
      // so the assertion proves the live UI section (not a post-hoc snapshot).
      await page.locator('#tour-console-btn').click();
      const tab = page.locator(`[data-testid="pi-console-tab-${b.family}"]`);
      await expect(tab).toBeVisible();
      await expect(tab).toContainText(b.family);
      await tab.click();
      const section = page.locator('[data-testid="pi-console-section"]');
      await expect(section).toBeVisible();
      await expect(section).toHaveAttribute('data-board-family', b.family);
      await expect(section).toHaveAttribute('data-board-id', 'pi1');
      await expect(section).toContainText('guest serial output');
      // rp4b echoes the typed command too; require the actual guest output
      // line (no "echo " prefix) so the needle is printed by the guest.
      const line = page.locator('[data-testid="pi-console-line"]')
        .filter({ hasText: needle })
        .filter({ hasNotText: 'echo ' })
        .first();

      // One retry: other agents may be running heavy e2e work in parallel,
      // and the Pyodide worker occasionally needs a second compile attempt.
      let sawNeedle = false;
      for (let attempt = 0; attempt < 2 && !sawNeedle; attempt += 1) {
        if (b.engine === 'sbc-emu') {
          const runP = page.evaluate(() => window.OpenHWE2E.run({ forMs: 12000 }));
          await page.waitForTimeout(1500);
          let typed = null;
          for (let i = 0; i < 60; i += 1) {
            typed = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'pi1'), `echo ${needle} > /dev/ttyAMA0\n`);
            if (typed?.ok) break;
            await page.waitForTimeout(250);
          }
          expect(typed?.ok, 'guest UART accepted the command').toBe(true);
          await runP;
        } else {
          const verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 4000, serialNeedle: 'PI_CONSOLE_NEEDLE' }));
          console.log(`${b.family} run attempt ${attempt + 1}:`, JSON.stringify({ ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons }));
        }
        try {
          await expect(line).toBeVisible({ timeout: 30000 });
          await expect(line).toContainText(needle);
          sawNeedle = true;
        } catch {
          console.log(`${b.family}: UI needle missing after attempt ${attempt + 1}, retrying run`);
        }
      }
      expect(sawNeedle, `${b.family} terminal printed ${needle}`).toBe(true);

      console.log(`PI_CONSOLE ${b.family}: title="${(await section.innerText()).split('\n')[0]}" needle="${(await line.innerText()).trim()}" errors=${errors.length}`);
      expect(errors).toEqual([]);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
