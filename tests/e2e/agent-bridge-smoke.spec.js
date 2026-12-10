import { test, expect } from '@playwright/test';
// ?agent=1 auto-connect behavior: page bridge dials the relay, helloAcked,
// avatar dot green. Skips gracefully when no relay runs on :8765 (dev-only),
// mirroring agent-relay.spec.js.
test('?agent=1 page bridge connects and avatar dot goes green', async ({ page }) => {
  test.setTimeout(180000);
  await page.route('**/api/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.goto('/simulator?agent=1&room=dev1', { waitUntil: 'domcontentloaded', timeout: 60000 });
  try {
    await page.waitForFunction(
      () => window.OpenHWAgent?.bridgeState?.connected && window.OpenHWAgent?.bridgeState?.helloAcked,
      null,
      { timeout: 30000 },
    );
  } catch {
    test.skip(true, 'relay not running on :8765 (dev-only)');
    return;
  }
  const st = await page.evaluate(() => ({
    room: window.OpenHWAgent.bridgeState.room,
    url: window.OpenHWAgent.bridgeState.url,
    toolsVersion: window.OpenHWAgent.toolsVersion,
  }));
  expect(st.room).toBe('dev1');
  expect(st.toolsVersion).toBe(1);
  const out = await page.evaluate(async () => {
    const r = await window.OpenHWAgent.call('agent.bridgeStatus', {});
    return r?.ok === true;
  });
  expect(out).toBe(true);
  await expect.poll(
    async () => page.getByTestId('agent-avatar-dot').evaluate((el) => getComputedStyle(el).backgroundColor),
    { timeout: 20000 },
  ).toBe('rgb(34, 197, 94)');
});
