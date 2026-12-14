import { test, expect } from '@playwright/test';

// AI Agent UI (feat/ai-agent-ui): avatar visible by default, drawer tabs +
// Settings (MCP + BYOK + permissions), BYOK chat loop against a MOCKED
// provider endpoint (route interception, deterministic canned tool calls —
// no real network/key), Ask approval/reject flow, Read-only block.
// Run serially against the worktree vite, e.g.:
//   PW_BASE_URL=http://localhost:5217 npx playwright test tests/e2e/agent-ui.spec.js --workers=1

const MOCK_BASE = 'https://mock-provider.test/v1';

function toolTurn(id, name, args) {
  return {
    choices: [{
      message: {
        content: '',
        tool_calls: [{
          id, type: 'function',
          function: { name, arguments: JSON.stringify(args || {}) },
        }],
      },
    }],
  };
}
function textTurn(text) {
  return { choices: [{ message: { content: text, tool_calls: [] } }] };
}

// Scripted mock provider. `state.queue` is consumed one response per
// request; `state.requests` records parsed bodies/headers for assertions.
async function installMockProvider(page, state) {
  await page.route(`${MOCK_BASE}/chat/completions`, async (route) => {
    const req = route.request();
    let body = {};
    try { body = JSON.parse(req.postData() || '{}'); } catch { /* keep {} */ }
    state.requests.push({ headers: req.headers(), body });
    const next = state.queue.length ? state.queue.shift() : textTurn('done');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(next),
    });
  });
}

async function openDrawer(page) {
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  const avatar = page.getByTestId('agent-avatar');
  await expect(avatar, 'agent avatar must exist only once (bottom zoom stack)').toHaveCount(1, { timeout: 90000 });
  await avatar.waitFor({ state: 'visible', timeout: 90000 });
  const avatarBox = await avatar.boundingBox();
  const zoomBox = await page.locator('button').filter({ hasText: /^\d+%$/ }).first().boundingBox();
  expect(avatarBox, 'agent avatar has no box').toBeTruthy();
  expect(zoomBox, 'zoom control has no box').toBeTruthy();
  expect(avatarBox.y, 'agent avatar should sit above the zoom bar').toBeLessThan(zoomBox.y);
  expect(avatarBox.x, 'agent avatar should sit at the right edge').toBeGreaterThan((page.viewportSize()?.width || 1280) - 90);
  await avatar.click();
  await page.getByTestId('agent-drawer').waitFor({ state: 'visible', timeout: 30000 });
  // Panel must open inside the canvas area just above the agent icon —
  // never inside or over the Right Panel (which sits right of <main>).
  const panelBox = await page.getByTestId('agent-drawer').boundingBox();
  const mainBox = await page.locator('[data-tour-id="tour-canvas"]').boundingBox();
  expect(panelBox, 'agent panel has no box').toBeTruthy();
  expect(mainBox, 'canvas main has no box').toBeTruthy();
  expect(panelBox.x, 'panel starts left of canvas').toBeGreaterThanOrEqual(mainBox.x);
  expect(panelBox.x + panelBox.width, 'panel extends right of canvas (over Right Panel?)').toBeLessThanOrEqual(mainBox.x + mainBox.width + 1);
  expect(panelBox.y + panelBox.height, 'panel extends below canvas').toBeLessThanOrEqual(mainBox.y + mainBox.height + 1);
  expect(panelBox.y + panelBox.height, 'panel bottom should sit just above the agent icon').toBeLessThanOrEqual(avatarBox.y + 1);
}

async function setupCircuit(page) {
  await page.waitForFunction(
    () => typeof window.OpenHWE2E === 'object' && window.OpenHWE2E !== null,
    null,
    { timeout: 90000 },
  );
  const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
    components: [
      { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 },
      { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 400, y: 150 },
    ],
    wires: [{ from: 'uno1:13', to: 'led1:A' }],
    code: 'void setup(){pinMode(13,OUTPUT);}\nvoid loop(){digitalWrite(13,HIGH);delay(500);}\n',
  }));
  expect(setup.ok).toBe(true);
}

async function componentCount(page) {
  return page.evaluate(async () => {
    const p = await window.OpenHWAgent.call('agent.getProject', {});
    const comps = p?.result?.components || p?.components || [];
    return comps.length;
  });
}

async function configureByok(page) {
  await page.getByTestId('agent-tab-settings').click();
  await page.getByTestId('agent-mode-byok').click();
  await page.getByTestId('agent-byok-baseurl').fill(MOCK_BASE);
  await page.getByTestId('agent-byok-model').fill('mock-model');
  await page.getByTestId('agent-byok-key').fill('test-key-123');
  await page.getByTestId('agent-tab-chat').click();
}

async function sendChat(page, text) {
  await page.getByTestId('agent-chat-input').fill(text);
  await page.getByTestId('agent-chat-send').click();
}

test.describe('AI Agent UI', () => {
  test.setTimeout(240000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('avatar visible by default; drawer opens without relay; Settings fields + permission switch persist', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 1000 });
    await openDrawer(page);

    // Floating panel above the zoom stack: drag the top-left grip up/left to
    // grow it (anchored bottom-right), and the size persists.
    const drawer = page.getByTestId('agent-drawer');
    const before = await drawer.boundingBox();
    const handle = await page.getByTestId('agent-panel-resize-handle').boundingBox();
    expect(before, 'agent panel has no box').toBeTruthy();
    expect(handle, 'agent resize handle has no box').toBeTruthy();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x - 60, handle.y - 40, { steps: 8 });
    await page.mouse.up();
    const after = await drawer.boundingBox();
    expect(after.width, 'panel did not grow wider on resize drag').toBeGreaterThan(before.width + 40);
    expect(after.height, 'panel did not grow taller on resize drag').toBeGreaterThan(before.height + 25);
    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('openhw.agentPanelSize') || '{}'));
    expect(persisted.width).toBeGreaterThan(before.width + 40);

    // Tabs present.
    for (const t of ['chat', 'tools', 'trace', 'settings']) {
      await expect(page.getByTestId(`agent-tab-${t}`)).toBeVisible();
    }

    // Settings: MCP fields + BYOK fields.
    await page.getByTestId('agent-tab-settings').click();

    // Opening the drawer must not force an MCP connection (no ?agent=1 here).
    await expect(page.getByTestId('agent-mcp-status')).toContainText('not connected');
    await expect(page.getByTestId('agent-mcp-url')).toBeVisible();
    await expect(page.getByTestId('agent-mcp-url')).toHaveValue(/8765/);
    await expect(page.getByTestId('agent-room')).toBeVisible();
    await expect(page.getByTestId('agent-byok-provider')).toBeVisible();
    await expect(page.getByTestId('agent-byok-key')).toBeVisible();
    await expect(page.getByTestId('agent-byok-model')).toBeVisible();
    await expect(page.getByTestId('agent-byok-test')).toBeVisible();

    // Permission modes switch + persist.
    await page.getByTestId('agent-permission-readonly').click();
    await expect(page.getByTestId('agent-permission-readonly')).toBeChecked();
    const perm = await page.evaluate(() => localStorage.getItem('openhw.agentUi.permission'));
    expect(perm).toBe('readonly');
    await page.getByTestId('agent-permission-ask').click();
    await expect(page.getByTestId('agent-permission-ask')).toBeChecked();

    // Tools tab lists backend tools.
    await page.getByTestId('agent-tab-tools').click();
    await expect(page.getByTestId('agent-tool-select')).toBeVisible();
    const toolCount = await page.getByTestId('agent-tool-select').locator('option').count();
    expect(toolCount).toBeGreaterThanOrEqual(30);
  });

  test('BYOK chat executes a harmless tool against the mocked provider', async ({ page }) => {
    const state = { queue: [], requests: [] };
    await installMockProvider(page, state);
    await openDrawer(page);
    await setupCircuit(page);
    await configureByok(page);

    state.queue.push(
      toolTurn('call-1', 'agent__getProject', {}),
      textTurn('Mock answer: inspected the project via agent.getProject.'),
    );
    await sendChat(page, 'inspect the circuit');

    const card = page.locator('[data-testid="agent-tool-card"][data-tool="agent.getProject"]').first();
    await expect(card).toBeVisible({ timeout: 30000 });
    await expect(card).toContainText('ok');
    await expect(page.getByTestId('agent-drawer')).toContainText('Mock answer: inspected the project');

    // Wire assertions: bearer key used, encoded tool name offered, tool result fed back.
    expect(state.requests.length).toBeGreaterThanOrEqual(2);
    expect(state.requests[0].headers.authorization).toBe('Bearer test-key-123');
    const names = (state.requests[0].body.tools || []).map((t) => t.function?.name);
    expect(names).toContain('agent__getProject');
    const second = JSON.stringify(state.requests[1].body);
    expect(second).toContain('"role":"tool"');
    // Key must not leak into project/activity surfaces we can observe.
    const mem = await page.evaluate(async () => {
      const r = await window.OpenHWAgent.call('agent.memoryRead', {});
      return r?.content || '';
    });
    expect(mem).not.toContain('test-key-123');
  });

  test('Ask mode approval places a component; rejection blocks; Read-only blocks writes', async ({ page }) => {
    const state = { queue: [], requests: [] };
    await installMockProvider(page, state);
    await openDrawer(page);
    await setupCircuit(page);
    await configureByok(page);
    const before = await componentCount(page);

    // 1) Ask-mode approval -> component placed.
    state.queue.push(
      toolTurn('call-place', 'agent__place', { type: 'openhw-led', x: 420, y: 200 }),
      textTurn('Placed the LED after approval.'),
    );
    await sendChat(page, 'place another led');
    await page.getByTestId('agent-approval-card').waitFor({ state: 'visible', timeout: 30000 });
    expect(await componentCount(page)).toBe(before);
    await page.getByTestId('agent-approval-approve').click();
    const placedCard = page.locator('[data-testid="agent-tool-card"][data-tool="agent.place"]').first();
    await expect(placedCard).toContainText('ok', { timeout: 30000 });
    await expect(page.getByTestId('agent-drawer')).toContainText('Placed the LED after approval.');
    expect(await componentCount(page)).toBe(before + 1);

    // 2) Ask-mode rejection -> blocked, count unchanged.
    state.queue.push(
      toolTurn('call-place-2', 'agent__place', { type: 'openhw-led', x: 460, y: 240 }),
      textTurn('Understood, not placing it.'),
    );
    await sendChat(page, 'place yet another led');
    await page.getByTestId('agent-approval-card').waitFor({ state: 'visible', timeout: 30000 });
    await page.getByTestId('agent-approval-reject').click();
    const rejectedCard = page.locator('[data-testid="agent-tool-card"][data-tool="agent.place"]').nth(1);
    await expect(rejectedCard).toContainText('rejected', { timeout: 30000 });
    expect(await componentCount(page)).toBe(before + 1);

    // 3) Read-only -> writeFile blocked with a clear card, file not created.
    await page.getByTestId('agent-tab-settings').click();
    await page.getByTestId('agent-permission-readonly').click();
    await page.getByTestId('agent-tab-chat').click();
    state.queue.push(
      toolTurn('call-write', 'agent__writeFile', { path: 'project/uno1/blocked.ino', content: 'void setup() {}\n' }),
      textTurn('Read-only mode prevents writes.'),
    );
    await sendChat(page, 'write a new sketch file');
    const blockedCard = page.locator('[data-testid="agent-tool-card"][data-tool="agent.writeFile"]').first();
    await expect(blockedCard).toContainText('blocked', { timeout: 30000 });
    await expect(blockedCard).toContainText('Read-only');
    const exists = await page.evaluate(async () => {
      const r = await window.OpenHWAgent.call('agent.readFile', { path: 'project/uno1/blocked.ino' });
      return r?.ok === true;
    });
    expect(exists).toBe(false);
  });
});
