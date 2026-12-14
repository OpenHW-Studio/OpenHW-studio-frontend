import { test, expect } from '@playwright/test';

test('F1 menu toggles Debug panel tab and persists preference', async ({ page }) => {
  test.setTimeout(60000);
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

  await expect(page.locator('[data-tour-id="tab-debug"]')).toHaveCount(0);

  await page.keyboard.press('F1');
  const toggle = page.getByTestId('toggle-debug-panel');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  await expect(page.locator('[data-tour-id="tab-debug"]')).toHaveCount(1);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await expect(page.locator('[data-tour-id="tab-debug"]')).toHaveCount(1);

  await page.keyboard.press('F1');
  await page.getByTestId('toggle-debug-panel').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-tour-id="tab-debug"]')).toHaveCount(0);
});

