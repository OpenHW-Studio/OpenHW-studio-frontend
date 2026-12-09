import { test, expect } from '@playwright/test';
import fs from 'node:fs';

/**
 * /report error collector cell.
 *
 * Proves, end to end on the real simulator page:
 *  (a) a REAL uncaught JS throw (timer callback, window 'error' listener)
 *      lands in the collector as source=runtime-js;
 *  (b) a browser-mode compile failure (Pico + missing include) lands as
 *      browser-compile (and the backend retry failure as backend-compile);
 *  (c) /report lists both, filters by source, expands detail, and the
 *      .txt/.json downloads are real non-trivial files.
 *
 * No long serial-needle waits: after the compile settles we poll the
 * collector / __openhwLastCompileResult side-channel for ≤20s each.
 */

async function gotoSimulator(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

function entriesOf(page) {
  return page.evaluate(() => window.__openhwErrorReport?.getEntries?.() || []);
}

test.describe('error report collector + /report page', () => {
  test.setTimeout(300000);

  test('captures JS throw + browser-compile failure, lists/filters/downloads on /report', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'browser');
    });
    await gotoSimulator(page);

    // (a) Real uncaught throw via the window-error listener path, plus a
    // direct collector-API entry so the source filter has a validation row.
    await page.evaluate(() => {
      setTimeout(() => { throw new Error('REPORT_REAL_THROW'); }, 0);
      window.__openhwErrorReport.captureError({
        source: 'validation',
        severity: 'warn',
        message: 'REPORT_API_VALIDATION',
        detail: { rule: 'unit-test' },
      });
    });
    await expect.poll(async () => {
      const list = await entriesOf(page);
      return list.some((e) => e.source === 'runtime-js' && e.message.includes('REPORT_REAL_THROW'));
    }, { timeout: 20000, message: 'window-error capture did not record REPORT_REAL_THROW' }).toBe(true);

    // (b) Browser-mode compile failure: Pico + a header that does not exist.
    // The in-browser compile fails (browser-compile entry + compiler-fallback
    // event), the backend retry also fails (backend-compile entry), and
    // genericBoardCompile records a failure __openhwLastCompileResult.
    const picoBadCode = [
      '#include <DefinitelyMissingReportHeader.h>',
      'void setup() { Serial1.begin(115200); }',
      'void loop() { delay(400); }',
    ].join('\n');
    let runError = null;
    try {
      const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'pico1', type: 'openhw-pico', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
      }), picoBadCode);
      expect(setup.ok).toBe(true);
      await page.evaluate(() => window.OpenHWE2E.run({ forMs: 4000, telemetryMode: 'detail' }));
    } catch (err) {
      // A failed compile may surface as a throw from run(); the collector
      // assertions below are the cell's real oracle.
      runError = String(err?.message || err);
    }
    console.log('REPORT_COMPILE_RUN_ERROR:', runError);

    // Compile settled (run returned/threw): poll side-channel + collector ≤20s.
    await expect.poll(async () => page.evaluate(() => window.__openhwLastCompileResult || null), {
      timeout: 20000, message: '__openhwLastCompileResult never settled after Pico bad-include compile',
    }).not.toBeNull();
    const lastResult = await page.evaluate(() => window.__openhwLastCompileResult);
    console.log('REPORT_LAST_COMPILE:', JSON.stringify({
      success: lastResult?.success, compileSource: lastResult?.compileSource,
      fallback: lastResult?.compilerFallback, errorCode: lastResult?.errorCode,
    }));

    await expect.poll(async () => {
      const list = await entriesOf(page);
      return list.some((e) => e.source === 'browser-compile');
    }, { timeout: 20000, message: 'browser-compile entry missing after failure' }).toBe(true);

    await expect.poll(async () => {
      const list = await entriesOf(page);
      return list.some((e) => e.source === 'backend-compile');
    }, { timeout: 20000, message: 'backend-compile entry missing after fallback failure' }).toBe(true);

    await page.evaluate(() => window.OpenHWE2E.stop().catch(() => {})).catch(() => {});

    // (c) /report page: entries, filter, expand, downloads, clear.
    await page.goto('/report', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await expect(page.getByTestId('report-entry').first()).toBeVisible({ timeout: 20000 });

    await expect(page.getByTestId('report-entry').filter({ hasText: 'REPORT_REAL_THROW' }).first())
      .toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('report-entry-source').filter({ hasText: 'runtime-js' }).first())
      .toBeVisible();
    const browserEntry = page.getByTestId('report-entry').filter({ hasText: 'browser-compile' }).first();
    await expect(browserEntry).toBeVisible({ timeout: 10000 });

    // Source filter narrows to the validation API entry only.
    await page.getByTestId('report-source-filter').selectOption('validation');
    await expect(page.getByTestId('report-entry').filter({ hasText: 'REPORT_API_VALIDATION' }).first())
      .toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('report-entry').filter({ hasText: 'REPORT_REAL_THROW' })).toHaveCount(0);
    await page.getByTestId('report-source-filter').selectOption('all');

    // Expandable detail on the browser-compile entry.
    await browserEntry.getByTestId('report-entry-toggle').click();
    await expect(browserEntry.getByTestId('report-entry-detail')).toBeVisible({ timeout: 10000 });

    // Download .txt — real file, AI-readable header + both markers.
    const txtDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('report-download-txt').click();
    const txtDownload = await txtDownloadPromise;
    expect(txtDownload.suggestedFilename()).toMatch(/^openhw-error-report-.*\.txt$/);
    const txtPath = await txtDownload.path();
    expect(txtPath).toBeTruthy();
    const txt = fs.readFileSync(txtPath, 'utf8');
    expect(txt.length).toBeGreaterThan(200);
    expect(txt).toContain('OpenHW Error Report');
    expect(txt).toContain('REPORT_REAL_THROW');
    expect(txt).toContain('browser-compile');

    // Download .json — structured {generatedAt, entries}.
    const jsonDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('report-download-json').click();
    const jsonDownload = await jsonDownloadPromise;
    expect(jsonDownload.suggestedFilename()).toMatch(/^openhw-error-report-.*\.json$/);
    const jsonPath = await jsonDownload.path();
    expect(jsonPath).toBeTruthy();
    const jsonText = fs.readFileSync(jsonPath, 'utf8');
    expect(jsonText.length).toBeGreaterThan(200);
    const parsed = JSON.parse(jsonText);
    expect(parsed.generatedAt).toBeTruthy();
    const sources = new Set(parsed.entries.map((e) => e.source));
    expect(sources.has('runtime-js')).toBe(true);
    expect(sources.has('browser-compile')).toBe(true);

    // Clear (with confirm dialog accepted).
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByTestId('report-clear').click();
    await expect(page.getByTestId('report-empty')).toBeVisible({ timeout: 10000 });
  });
});
