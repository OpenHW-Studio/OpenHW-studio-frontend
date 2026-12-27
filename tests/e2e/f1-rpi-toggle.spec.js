import { test, expect } from '@playwright/test';

test('F1 menu Raspberry Pi 3/4/5 boards toggle is OFF by default and persists preference', async ({ page }) => {
  test.setTimeout(60000);
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });

  // By default RPi boards are hidden from palette
  await expect(page.locator('[data-tour-type="openhw-pi3"]')).toHaveCount(0);
  await expect(page.locator('[data-tour-type="openhw-rp4a"]')).toHaveCount(0);
  await expect(page.locator('[data-tour-type="openhw-rp4b"]')).toHaveCount(0);
  await expect(page.locator('[data-tour-type="openhw-pi5"]')).toHaveCount(0);

  // Open F1 menu and toggle ON
  await page.keyboard.press('F1');
  const toggle = page.getByTestId('toggle-rpi-boards');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  // RPi boards should now be visible in palette — exactly ONE RPi 4 B
  // tile (canonical openhw-rp4a, engine selectable in its context menu).
  // Legacy openhw-rp4b stays hidden even with the toggle ON: it is the
  // pre-merge sbc-emu identity, kept only so saved projects resolve.
  await expect(page.locator('[data-tour-type="openhw-pi3"]')).toHaveCount(1);
  await expect(page.locator('[data-tour-type="openhw-rp4a"]')).toHaveCount(1);
  await expect(page.locator('[data-tour-type="openhw-rp4b"]')).toHaveCount(0);
  await expect(page.locator('[data-tour-type="openhw-pi5"]')).toHaveCount(1);

  // Persists across reload
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
  await expect(page.locator('[data-tour-type="openhw-pi3"]')).toHaveCount(1);
  await expect(page.locator('[data-tour-type="openhw-pi5"]')).toHaveCount(1);

  // Toggle back OFF
  await page.keyboard.press('F1');
  await page.getByTestId('toggle-rpi-boards').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-tour-type="openhw-pi3"]')).toHaveCount(0);
  await expect(page.locator('[data-tour-type="openhw-pi5"]')).toHaveCount(0);
});
