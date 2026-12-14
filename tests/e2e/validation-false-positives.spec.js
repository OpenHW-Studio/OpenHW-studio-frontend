import { test, expect } from '@playwright/test';

/**
 * Validation must not cry wolf on correct circuits.
 *
 * Regression coverage for the false-positive fixes in
 * openhw-studio-emulator/src/circuit-validation (active-low LED read as
 * reverse breakdown, Pico GP15 flagged unwired by the sync analyzer,
 * sensor VCC on a 3.3V rail read as a 5V mixed-rail hard tie) and the
 * frontend rule that warn-only validation results no longer pop the
 * Circuit Warning toast/panel.
 *
 * Each correct circuit must actually RUN (pace store appears) with no
 * 'Circuit Error' / 'Circuit Warning' toast. The negative control (a real
 * 5V-GND short) must still block with 'Circuit Error' — validation is less
 * strict, not disabled.
 */

const BLINK = 'void setup(){pinMode(13,OUTPUT);}\nvoid loop(){digitalWrite(13,HIGH);delay(500);digitalWrite(13,LOW);delay(500);}';

async function gotoSimulator(page) {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'backend');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
}

async function setup(page, circuit) {
  await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
}

/**
 * Start a run and poll until `until()` is satisfied (or timeout), capturing
 * whether a validation toast title ever appeared in the DOM (toasts
 * auto-dismiss after 10s, so we poll instead of sampling at the end).
 */
async function runAndPoll(page, { timeoutMs = 150000 } = {}) {
  const runPromise = page.evaluate(() => window.OpenHWE2E.run({ forMs: 9000 }));
  const seen = { circuitError: false, circuitWarning: false, shortError: false, ran: false };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await page.evaluate(() => {
      const text = document.body?.innerText || '';
      return {
        circuitError: text.includes('Circuit Error'),
        circuitWarning: text.includes('Circuit Warning'),
        shortError: text.includes('FATAL SHORT CIRCUIT'),
        paceBoards: Object.keys(window.__simPaceByBoard || {}),
      };
    });
    seen.circuitError ||= snap.circuitError;
    seen.circuitWarning ||= snap.circuitWarning;
    seen.shortError ||= snap.shortError;
    if (snap.paceBoards.length > 0) seen.ran = true;
    if (seen.circuitError || seen.shortError || seen.ran) break;
    await page.waitForTimeout(400);
  }
  const runResult = await runPromise.catch((e) => ({ error: String(e) }));
  return { seen, runResult };
}

const UNO = { id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 };
const LED = (id) => ({ id, type: 'openhw-led', attrs: { color: 'red' }, x: 400, y: 150 });
const RES = (id, value = '220') => ({ id, type: 'openhw-resistor', attrs: { value }, x: 280, y: 150 });

test.describe('validation false positives (correct circuits must run clean)', () => {
  test.setTimeout(900000);

  test('uno LED blink (active-high) runs with no validation toast', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [UNO, RES('r1'), LED('led1')],
      wires: [
        { from: 'uno1:13', to: 'r1:p1' },
        { from: 'r1:p2', to: 'led1:A' },
        { from: 'led1:K', to: 'uno1:gnd_1' },
      ],
      code: BLINK,
    });
    const { seen } = await runAndPoll(page);
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('uno LED active-low (5V-R-LED-D13) runs with no validation toast', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [UNO, RES('r1'), LED('led1')],
      wires: [
        { from: 'uno1:5V', to: 'r1:p1' },
        { from: 'r1:p2', to: 'led1:A' },
        { from: 'led1:K', to: 'uno1:13' },
      ],
      code: 'void setup(){pinMode(13,OUTPUT);}\nvoid loop(){digitalWrite(13,LOW);delay(500);digitalWrite(13,HIGH);delay(500);}',
    });
    const { seen } = await runAndPoll(page);
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('uno button INPUT_PULLUP runs with no validation toast', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        UNO,
        { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 300, y: 150 },
      ],
      wires: [
        { from: 'uno1:2', to: 'btn1:1l' },
        { from: 'btn1:2l', to: 'uno1:gnd_1' },
      ],
      code: 'void setup(){pinMode(2,INPUT_PULLUP);}\nvoid loop(){ if(digitalRead(2)==LOW) delay(10); }',
    });
    const { seen } = await runAndPoll(page);
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('uno SSD1306 OLED on A4/A5 runs with no validation toast', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        UNO,
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 400, y: 150 },
      ],
      wires: [
        { from: 'uno1:5V', to: 'oled1:VCC' },
        { from: 'uno1:gnd_1', to: 'oled1:GND' },
        { from: 'uno1:A5', to: 'oled1:SCL' },
        { from: 'uno1:A4', to: 'oled1:SDA' },
      ],
      code: '#include <Wire.h>\nvoid setup(){Wire.begin();}\nvoid loop(){ delay(100); }',
    });
    const { seen } = await runAndPoll(page);
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('pico DHT22 powered from 3V3 runs with no mixed-rail error', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        { id: 'pico1', type: 'openhw-pico', attrs: {}, x: 100, y: 100 },
        { id: 'dht1', type: 'openhw-dht22', attrs: {}, x: 400, y: 150 },
        RES('r1', '10000'),
      ],
      wires: [
        { from: 'pico1:3V3', to: 'dht1:VCC' },
        { from: 'pico1:GND', to: 'dht1:GND' },
        { from: 'pico1:GP15', to: 'dht1:DATA' },
        { from: 'dht1:DATA', to: 'r1:p1' },
        { from: 'r1:p2', to: 'pico1:3V3' },
      ],
      code: 'void setup(){pinMode(15,INPUT);}\nvoid loop(){ digitalRead(15); delay(100); }',
    });
    const { seen } = await runAndPoll(page);
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('esp32 LED blink runs with no validation toast', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        RES('r1'), LED('led1'),
      ],
      wires: [
        { from: 'esp1:13', to: 'r1:p1' },
        { from: 'r1:p2', to: 'led1:A' },
        { from: 'led1:K', to: 'esp1:GND.2' },
      ],
      code: BLINK,
    });
    const { seen } = await runAndPoll(page, { timeoutMs: 240000 });
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('stm32f1 bluepill LED blink (PC13) runs with no validation toast', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        { id: 'f1', type: 'openhw-stm32-bluepill', attrs: {}, x: 100, y: 100 },
        RES('r1'), LED('led1'),
      ],
      wires: [
        { from: 'f1:PC13', to: 'r1:p1' },
        { from: 'r1:p2', to: 'led1:A' },
        { from: 'led1:K', to: 'f1:GND.1' },
      ],
      code: 'void setup(){pinMode(PC13,OUTPUT);}\nvoid loop(){digitalWrite(PC13,HIGH);delay(500);digitalWrite(PC13,LOW);delay(500);}',
    });
    const { seen } = await runAndPoll(page, { timeoutMs: 240000 });
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('arduino mega LED blink runs with no validation toast', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        { id: 'mega1', type: 'openhw-arduino-mega', attrs: {}, x: 100, y: 100 },
        RES('r1'), LED('led1'),
      ],
      wires: [
        { from: 'mega1:13', to: 'r1:p1' },
        { from: 'r1:p2', to: 'led1:A' },
        { from: 'led1:K', to: 'mega1:GND.1' },
      ],
      code: BLINK,
    });
    const { seen } = await runAndPoll(page, { timeoutMs: 240000 });
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('esp32 SPI bus to NRF24 runs with no validation toast', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'nrf1', type: 'openhw-nrf24l01', attrs: {}, x: 420, y: 150 },
      ],
      wires: [
        { from: 'esp1:3V3', to: 'nrf1:VCC' },
        { from: 'esp1:GND.2', to: 'nrf1:GND' },
        { from: 'esp1:18', to: 'nrf1:SCK' },
        { from: 'esp1:23', to: 'nrf1:MOSI' },
        { from: 'esp1:19', to: 'nrf1:MISO' },
        { from: 'esp1:5', to: 'nrf1:CSN' },
        { from: 'esp1:4', to: 'nrf1:CE' },
      ],
      code: '#include <SPI.h>\nvoid setup(){SPI.begin(); pinMode(4,OUTPUT);}\nvoid loop(){ delay(100); }',
    });
    const { seen } = await runAndPoll(page, { timeoutMs: 240000 });
    expect(seen.circuitError).toBe(false);
    expect(seen.circuitWarning).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('esp32 strapping GPIO12 tied to GND warns but does not block', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        RES('r1'), LED('led1'),
      ],
      wires: [
        { from: 'esp1:13', to: 'r1:p1' },
        { from: 'r1:p2', to: 'led1:A' },
        { from: 'led1:K', to: 'esp1:GND.2' },
        { from: 'esp1:12', to: 'esp1:GND.2' },
      ],
      code: BLINK,
    });
    const { seen } = await runAndPoll(page, { timeoutMs: 240000 });
    // Warn-only: the run proceeds (no blocking Circuit Error toast).
    expect(seen.circuitError).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('esp32 input-only GPIO34 driven as output warns but does not block', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        RES('r1'), LED('led1'),
      ],
      wires: [
        { from: 'esp1:34', to: 'r1:p1' },
        { from: 'r1:p2', to: 'led1:A' },
        { from: 'led1:K', to: 'esp1:GND.2' },
      ],
      code: 'void setup(){pinMode(34,OUTPUT);}\nvoid loop(){digitalWrite(34,HIGH);delay(500);digitalWrite(34,LOW);delay(500);}',
    });
    const { seen } = await runAndPoll(page, { timeoutMs: 240000 });
    expect(seen.circuitError).toBe(false);
    expect(seen.ran).toBe(true);
  });

  test('NEGATIVE CONTROL: direct 5V-GND short still blocks with Circuit Error', async ({ page }) => {
    await gotoSimulator(page);
    await setup(page, {
      components: [UNO],
      wires: [{ from: 'uno1:5V', to: 'uno1:gnd_1' }],
      code: BLINK,
    });
    const { seen } = await runAndPoll(page);
    // The validation panel lists the fatal error and the run never starts.
    expect(seen.shortError || seen.circuitError).toBe(true);
    expect(seen.ran).toBe(false);
  });
});
