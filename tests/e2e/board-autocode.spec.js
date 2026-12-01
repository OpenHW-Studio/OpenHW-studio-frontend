import { test, expect } from '@playwright/test';

/**
 * Board AutoCode proof — one cell per board family, LED + I2C SSD1306.
 *
 * Real browser flow (no shortcuts): board + components are placed, the
 * component right-click menu's AutoCode item is clicked twice (LED, OLED),
 * the generated main file is asserted for extension/language/pins/stable
 * markers, then the generated source is run verbatim and the HOST component
 * model must react (verdict.pass + LED illuminated + OLED VRAM lit).
 *
 * Nothing is skipped. rp4b's generated lines are BusyBox shell commands typed
 * into the guest UART, which is that board's real execution path.
 */
const VIEWPORT = { width: 1360, height: 860 };

const BOARDS = [
  { key: 'esp32s3', type: 'openhw-esp32s3', family: 'esp32s3', lang: 'arduino', ext: '.ino', needle: 'SSD1306=OK', ledPin: '5', sda: '6', scl: '7', ledWire: 'GPIO5', sdaWire: 'GPIO6', sclWire: 'GPIO7' },
  { key: 'esp32c3', type: 'openhw-esp32c3', family: 'esp32c3', lang: 'arduino', ext: '.ino', needle: 'SSD1306=OK', ledPin: '5', sda: '6', scl: '7', ledWire: 'GPIO5', sdaWire: 'GPIO6', sclWire: 'GPIO7' },
  { key: 'esp32c6', type: 'openhw-esp32c6', family: 'esp32c6', lang: 'arduino', ext: '.ino', needle: 'SSD1306=OK', ledPin: '5', sda: '6', scl: '7', ledWire: 'GPIO5', sdaWire: 'GPIO6', sclWire: 'GPIO7' },
  { key: 'pi3', type: 'openhw-pi3', family: 'pyodide-pi', lang: 'python', ext: '.py', needle: 'AUTO_OLED', ledPin: '17', sda: '2', scl: '3', ledWire: '17', sdaWire: '2', sclWire: '3' },
  { key: 'rp4a', type: 'openhw-rp4a', family: 'pyodide-pi', lang: 'python', ext: '.py', needle: 'AUTO_OLED', ledPin: '17', sda: '2', scl: '3', ledWire: '17', sdaWire: '2', sclWire: '3' },
  { key: 'pi5', type: 'openhw-pi5', family: 'pyodide-pi', lang: 'python', ext: '.py', needle: 'AUTO_OLED', ledPin: '17', sda: '2', scl: '3', ledWire: '17', sdaWire: '2', sclWire: '3' },
  { key: 'rp4b', type: 'openhw-rp4b', family: 'sbc-emu', lang: 'shell', ext: '.py', needle: 'AUTO_LED=ON', ledPin: '17', sda: '2', scl: '3', ledWire: '17', sdaWire: '2', sclWire: '3' },
];

const telemetryOf = (verdict, id) =>
  (verdict?.telemetry || []).find((t) => String(t?.id) === String(id));
const stateOf = (verdict, id) => telemetryOf(verdict, id)?.details?.state || verdict?.liveOop?.[id] || {};
const isLit = (s) => s.illuminated === true || Boolean(s.glow)
  || Number(s.brightness ?? 0) > 0 || Number(s.current ?? 0) > 0
  || /^(dim|on|bright|lit)$/i.test(String(s.status || ''));
const litVram = (s) => {
  const vram = s.vram || {};
  const lit = Object.values(vram).filter((v) => Number(v) > 0).length;
  return lit + Number(s.vramFillPercentage ?? 0);
};

async function openSimulator(page, key) {
  page.on('pageerror', (e) => console.log(`${key} PAGEERROR:`, String(e?.message || e).slice(0, 300)));
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.route('**/api/**', async (route) => {
    if (route.request().url().includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  // Other agents edit shared sources in parallel lanes: drop ONLY HMR frames.
  await page.routeWebSocket((url) => url.host === 'localhost:5173', (ws) => {
    const server = ws.connectToServer();
    server.onMessage((msg) => {
      if (/"type":"(update|full-reload)"/.test(String(msg))) return;
      ws.send(msg);
    });
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

function circuit(b, code = '') {
  return {
    components: [
      { id: 'board1', type: b.type, attrs: {}, x: 60, y: 80 },
      { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 80 },
      { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 430, y: 240 },
    ],
    wires: [
      { from: `board1:${b.ledWire}`, to: 'led1:A' },
      { from: 'board1:GND.1', to: 'led1:K' },
      { from: `board1:${b.sdaWire}`, to: 'oled1:SDA' },
      { from: `board1:${b.sclWire}`, to: 'oled1:SCL' },
      { from: 'board1:3V3', to: 'oled1:VCC' },
      { from: 'board1:GND.1', to: 'oled1:GND' },
    ],
    code,
  };
}

async function autoCode(page, id) {
  const el = page.locator(`#comp-master-${id}`);
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  expect(box, `${id} has a box`).not.toBeNull();
  await page.mouse.click(box.x + 12, box.y + 12, { button: 'right' });
  await expect(page.locator('.canvas-menu .canvas-menu-item').first()).toBeVisible();
  const item = page.locator('.canvas-menu .canvas-menu-item', { hasText: 'AutoCode' }).first();
  await expect(item).toBeVisible();
  await item.click();
  await page.waitForFunction(
    (cid) => (window.__openhwAutocodeLog || []).some((e) => e.compId === cid),
    id,
    { timeout: 20000 },
  );
}

test.use({ viewport: VIEWPORT });
test.setTimeout(300000);

for (const b of BOARDS) {
  test(`${b.type}: AutoCode LED + I2C OLED generates ${b.ext}/${b.lang} and drives host models`, async ({ page }) => {
    await openSimulator(page, b.key);
    const cfg = circuit(b);
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), cfg);
    expect(setup.ok).toBe(true);
    await page.waitForTimeout(700);

    await autoCode(page, 'led1');
    await autoCode(page, 'oled1');
    const logs = await page.evaluate(() => window.__openhwAutocodeLog || []);
    const led = logs.find((e) => e.compId === 'led1');
    const oled = logs.find((e) => e.compId === 'oled1');
    expect(led, 'LED AutoCode log').toBeTruthy();
    expect(oled, 'OLED AutoCode log').toBeTruthy();
    for (const e of [led, oled]) {
      expect(e.family).toBe(b.family);
      expect(e.language).toBe(b.lang);
      expect(e.filename.endsWith(b.ext)).toBe(true);
      expect(e.path.startsWith('project/board1/')).toBe(true);
      expect(e.content).toContain(`autocoding for ${e.compId} start`);
      expect(e.content).toContain(`autocoding for ${e.compId} end`);
    }
    // rp4b records the sysfs number (512 + BCM), the others the BCM pin id.
    expect(led.pins.A).toBe(b.lang === 'shell' ? String(512 + Number(b.ledPin)) : b.ledPin);
    expect(oled.pins.SDA).toBe(b.sda);
    expect(oled.pins.SCL).toBe(b.scl);
    if (b.lang === 'arduino') {
      expect(oled.content).toContain(`Wire.begin(${b.sda}, ${b.scl})`);
      expect(led.content).toContain(`digitalWrite(${b.ledPin}, HIGH)`);
    } else if (b.lang === 'python') {
      expect(oled.content).toContain('import smbus');
      expect(led.content).toContain('import RPi.GPIO as GPIO');
    } else {
      expect(oled.content).toContain('/bin/guestbus i2cw 3c');
      expect(led.content).toContain(`/sys/class/gpio/gpio${512 + Number(b.ledPin)}/value`);
    }

    // Determinism: a second AutoCode of the same component replaces its block.
    const before = oled.content;
    await autoCode(page, 'oled1');
    const afterLogs = await page.evaluate(() => window.__openhwAutocodeLog || []);
    const regenerated = afterLogs.filter((e) => e.compId === 'oled1').at(-1);
    expect(regenerated.content).toBe(before);
    // Arduino emits three blocks (globals/setup/loop), Python/shell one.
    const markerCount = (regenerated.content.match(/autocoding for oled1 start/g) || []).length;
    expect(markerCount).toBe((before.match(/autocoding for oled1 start/g) || []).length);
    expect(markerCount).toBeGreaterThan(0);
    const finalCode = regenerated.content;

    // Run the generated source verbatim (rp4b: type it into the guest UART).
    const runCfg = b.lang === 'shell' ? circuit(b, '# rp4b generated shell lines\n') : circuit(b, finalCode);
    const reset = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), runCfg);
    expect(reset.ok).toBe(true);
    await page.waitForTimeout(600);

    let runPromise;
    if (b.lang === 'shell') {
      runPromise = page.evaluate((o) => window.OpenHWE2E.run(o), {
        forMs: 18000, telemetryMode: 'detail', selectTelemetry: ['led1', 'oled1'], serialNeedle: b.needle,
      });
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        const typed = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'board1'), finalCode);
        if (typed.ok) break;
        await page.waitForTimeout(250);
      }
    } else {
      runPromise = page.evaluate((o) => window.OpenHWE2E.run(o), {
        forMs: b.family.startsWith('esp32') ? 30000 : 25000,
        telemetryMode: 'detail', selectTelemetry: ['led1', 'oled1'], serialNeedle: b.needle,
      });
    }
    const verdict = await runPromise;
    console.log(b.key, 'VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: String(verdict.serial || '').slice(0, 3000),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain(b.needle);

    // HOST truth, not a guest self-report. The Pyodide bridge publishes state
    // on its own tick; poll the live snapshot briefly before judging.
    let host = verdict;
    for (let i = 0; i < 12; i += 1) {
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      if (isLit(stateOf(snap, 'led1')) && litVram(stateOf(snap, 'oled1')) > 0) { host = snap; break; }
      await page.waitForTimeout(500);
    }
    const ledState = stateOf(host, 'led1');
    const oledState = stateOf(host, 'oled1');
    console.log(b.key, 'HOST', JSON.stringify({
      led: { illuminated: ledState.illuminated, glow: ledState.glow, brightness: ledState.brightness },
      oled: { lit: litVram(oledState), rx: oledState.i2cRxBytes },
    }));
    expect(isLit(ledState), `${b.key} LED host model lit`).toBe(true);
    expect(litVram(oledState), `${b.key} OLED host VRAM lit`).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
}
