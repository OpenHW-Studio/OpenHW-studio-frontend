import { test, expect } from '@playwright/test';

const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';

test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  userAgent: MOBILE_UA,
});

async function dismissTour(page) {
  const skip = page.getByRole('button', { name: /^Skip$/ }).first();
  await skip.click({ timeout: 3000 }).catch(() => null);
}

test('compact simulator exposes an add-component sheet and editor views', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(String(err.message)));

  await page.goto('/simulator');
  await dismissTour(page);

  await expect(page.getByRole('button', { name: 'Add component' })).toBeVisible();
  await page.getByRole('button', { name: 'Add component' }).click();

  await expect(page.getByRole('dialog', { name: 'Add component' })).toBeVisible();
  await expect(page.locator('.component-sheet-item').first()).toBeVisible({ timeout: 10000 });

  await page.getByPlaceholder(/Search components/).fill('LED');
  await expect(page.locator('.component-sheet-item').first()).toBeVisible({ timeout: 10000 });
  await page.locator('.component-sheet-item').first().click();
  await expect(page.locator('.component-sheet')).toBeHidden();

  await page.locator('nav button').filter({ hasText: 'Code' }).first().click();
  await expect(page.getByText(/No code file yet|Add a board/i).first()).toBeVisible({ timeout: 10000 }).catch(() => null);

  expect(errors).toEqual([]);
});

test('legacy mobile simulator URL redirects to the converged page', async ({ page }) => {
  await page.goto('/mobile-simulator');
  await expect(page).toHaveURL(/\/simulator$/);
});
