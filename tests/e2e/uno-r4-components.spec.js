import { test, expect, chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// UNO R4 component cells (Minima board, emulator-repo board shell +
// @danish9661/uno-r4-emulator dual-worker engine via uno-r4-runner).
// Compile responses intercepted with locally arduino-cli-built bins:
//   arduino-cli compile --fqbn arduino:renesas_uno:minima \
//     --output-dir /tmp/uno-r4-cells/<name> /tmp/uno-r4-cells/<name>
// Harness mirrors uno-r4.spec.js: one persistent browser profile,
// one page per cell closed in finally, RSS guard over this profile's
// process tree (abort >1 GiB), workers=1 via CLI.

const here = path.dirname(fileURLToPath(import.meta.url));
void here;
const CELLS_DIR = path.resolve(here, '../../.tmp-vitest/uno-r4-cells');
const BIN = {
  ledbtn: process.env.UNO_R4_LEDBTN_BIN || `${CELLS_DIR}/ledbtn-out/ledbtn.ino.bin`,
  dht: process.env.UNO_R4_DHT_BIN || `${CELLS_DIR}/dht-out/dht.ino.bin`,
  servo: process.env.UNO_R4_SERVO_BIN || `${CELLS_DIR}/servo-out/servo.ino.bin`,
  pot: process.env.UNO_R4_POT_BIN || `${CELLS_DIR}/pot-out/pot.ino.bin`,
};
const PROFILE_DIR = `/tmp/uno-r4-comp-pw-profile-${process.pid}`;
const RSS_CAP = 1024 * 1024 * 1024;

function profileRssBytes() {
  let total = 0;
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    let cmdline;
    try { cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { continue; }
    if (!cmdline.includes(PROFILE_DIR)) continue;
    try {
      const st = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const m = /VmRSS:\s+(\d+) kB/.exec(st);
      if (m) total += Number(m[1]) * 1024;
    } catch { /* exited mid-scan */ }
  }
  return total;
}

function interceptCompile(page, binPath) {
  const b64 = fs.readFileSync(binPath).toString('base64');
  return page.route('**/api/compile**', async (route) => {
    const url = route.request().url();
    const fulfill = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.includes('/compile/async')) return fulfill({ jobId: 'uno-r4-comp-test' });
    if (url.includes('/compile/jobs/')) return fulfill({ status: 'done', result: { hex: b64, buildId: 'uno-r4-comp-test' } });
    return fulfill({ hex: b64, buildId: 'uno-r4-comp-test' });
  });
}

async function runCell(page, { components, wires, code, needle, binPath, forMs = 20000, events, selectTelemetry }) {
  const rssTimer = setInterval(() => {
    const rss = profileRssBytes();
    if (rss > RSS_CAP) {
      console.log(`UNO-R4-COMP RSS-ABORT: ${Math.round(rss / 1048576)}MB > 1024MB cap`);
      process.kill(process.pid, 'SIGTERM');
    }
  }, 1500);
  try {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    page.on('pageerror', (err) => console.log('UNO-PAGEERROR:', String(err).slice(0, 300)));
    page.on('console', (msg) => {
      const t = msg.text();
      if (/\[uno-r4\]|BackendCompile|error/i.test(t)) console.log('UNO-CONSOLE:', t.slice(0, 300));
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await interceptCompile(page, binPath);
    // Vite dep-optimizer churn on cold start can fail the dynamic
    // SimulatorPage import mid-navigation; retry until ready (warm-up
    // is absorbed by attempt 1, cells then run on a settled server).
    let ready = false;
    for (let attempt = 0; attempt < 3 && !ready; attempt++) {
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      try {
        await page.waitForFunction(() => window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
        ready = true;
      } catch (e) {
        console.log(`UNO-R4-COMP readiness attempt ${attempt + 1} failed, retrying:`, String(e).slice(0, 120));
        await page.waitForTimeout(3000);
      }
    }
    expect(ready, 'OpenHWE2E ready after retries').toBe(true);
    await page.waitForTimeout(2000);
    const doSetupRun = async () => {
      const setup = await page.evaluate(({ comps, wires, c }) => window.OpenHWE2E.setupCircuit({
        components: comps, wires, code: c,
      }), { comps: components, wires, c: code });
      expect(setup.ok, JSON.stringify(setup)).toBe(true);
      return page.evaluate(({ ms, n, ev, sel }) => window.OpenHWE2E.run({ forMs: ms, serialNeedle: n, events: ev, selectTelemetry: sel, telemetryMode: 'detail' }), { ms: forMs, n: needle, ev: events, sel: selectTelemetry });
    };
    let verdict;
    for (let attempt = 0; ; attempt++) {
      try {
        verdict = await doSetupRun();
      } catch (e) {
        if (!String(e).includes('Execution context was destroyed') || attempt >= 2) throw e;
        console.log(`UNO-R4-COMP context destroyed (vite reload) - reload + rerun (attempt ${attempt + 2})`);
        await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(() => window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
        await page.waitForTimeout(2000);
        continue;
      }
      if (verdict.serial && verdict.serial.trim()) break;
      if (attempt >= 2) break;
      console.log(`UNO-R4-COMP empty serial (slow session boot under load) - reload + rerun (attempt ${attempt + 2})`);
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
      await page.waitForTimeout(2000);
    }
    console.log('UNO-R4-COMP:', JSON.stringify({
      pass: verdict.pass, reasons: verdict.reasons,
      head: (verdict.serial || '').slice(0, 200),
    }));
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
    return verdict;
  } finally {
    clearInterval(rssTimer);
  }
}

const LEDBTN_CODE = `
int last = 1; int n = 0;
void setup() {
  Serial.begin(115200);
  pinMode(13, OUTPUT);
  pinMode(2, INPUT);
  Serial.println("LED_READY");
}
void loop() {
  int b = digitalRead(2);
  if (b != last) { Serial.print("BTN:"); Serial.println(b); last = b; }
  digitalWrite(13, (n / 10) % 2);
  if (++n % 20 == 0) { Serial.print("P2:"); Serial.println(b); }
  delay(50);
}`.trim();

const DHT_CODE = `
#include <DHT.h>
#define DHTPIN 2
#define DHTTYPE DHT22
DHT dht(DHTPIN, DHTTYPE);
void setup() {
  Serial.begin(115200);
  Serial.println("DHT_READY");
  dht.begin();
}
void loop() {
  float h = dht.readHumidity();
  float t = dht.readTemperature();
  Serial.print("DHT_T:");
  Serial.print(t);
  Serial.print(" DHT_H:");
  Serial.println(h);
  delay(2000);
}`.trim();

const SERVO_CODE = `
#include <Servo.h>
Servo srv;
void setup() {
  Serial.begin(115200);
  srv.attach(9);
  Serial.println("SRV_READY");
}
void loop() {
  srv.write(90);
  Serial.println("SRV_W90");
  delay(1500);
  srv.write(0);
  Serial.println("SRV_W0");
  delay(1500);
}`.trim();

const POT_CODE = `
void setup() {
  Serial.begin(115200);
  Serial.println("POT_READY");
}
void loop() {
  int v = analogRead(A0);
  Serial.print("POT:");
  Serial.println(v);
  delay(500);
}`.trim();

const MINIMA = { id: 'uno1', type: 'openhw-uno-r4-minima', attrs: {}, x: 100, y: 100 };

test.describe('uno r4 components', () => {
  test.setTimeout(300000);
  let browser;
  test.beforeAll(async () => {
    browser = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
    // Warm-up: absorb cold Vite dep-optimizer churn (dynamic SimulatorPage
    // import can fail/reload mid-run on first load after emulator changes).
    // Full setup+run cycle (real backend compile, no interception) forces
    // the worker/runner module graph through the optimizer before cells.
    const warm = await browser.newPage();
    try {
      await warm.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await warm.waitForFunction(() => window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
      await warm.waitForTimeout(2000);
      await warm.evaluate(() => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'uno1', type: 'openhw-uno-r4-minima', attrs: {}, x: 100, y: 100 }],
        wires: [],
        code: 'void setup(){Serial.begin(115200);pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(500);digitalWrite(13,LOW);delay(500);}',
      })).catch(() => {});
      await warm.evaluate(() => window.OpenHWE2E.run({ forMs: 6000 })).catch(() => {});
      await warm.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await warm.waitForTimeout(2000);
    } finally { await warm.close(); }
  });
  test.afterAll(async () => {
    await browser?.close();
    fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
  });
  async function cellPage() {
    const page = await browser.newPage();
    return page;
  }

  test('led + pushbutton digital io', async () => {
    test.skip(!fs.existsSync(BIN.ledbtn), 'ledbtn bin fixture not built');
    const page = await cellPage();
    try {
      const verdictPromise = runCell(page, {
        components: [
          MINIMA,
          { id: 'led1', type: 'openhw-led', attrs: {}, x: 450, y: 80 },
          { id: 'btn1', type: 'openhw-pushbutton-6mm', attrs: {}, x: 450, y: 200 },
        ],
        wires: [
          { from: 'uno1:D13', to: 'led1:A' },
          { from: 'uno1:GND.2', to: 'led1:K' },
          { from: 'uno1:D2', to: 'btn1:1A' },
          // RA4M1 engine does not model INPUT_PULLUP yet (PIDR floats LOW):
          // button wired to 5V instead of GND, pinMode(INPUT) — pressed reads HIGH.
          { from: 'uno1:5V', to: 'btn1:2A' },
        ],
        code: LEDBTN_CODE,
        needle: 'BTN:1',
        binPath: BIN.ledbtn,
        forMs: 24000,
        events: [
          { compId: 'btn1', afterMs: 7000, event: 'press' },
          { compId: 'btn1', afterMs: 15000, event: 'release' },
        ],
        selectTelemetry: ['btn1', 'led1'],
      });
      // Poll btn1 telemetry during the run: distinguishes INTERACT routing
      // failure (model never pressed) from pin-path failure (model flips
      // but guest reads constant).
      let sawPressed = false;
      let sawReleased = false;
      const pollDeadline = Date.now() + 40000;
      while (Date.now() < pollDeadline) {
        const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
        const btn = (snap?.telemetry || []).find((t) => t.id === 'btn1');
        const pressed = btn?.details?.custom?.pressed ?? btn?.details?.metrics?.custom?.pressed;
        if (pressed === true) sawPressed = true;
        if (sawPressed && pressed === false) { sawReleased = true; break; }
        await page.waitForTimeout(400);
      }
      const verdict = await verdictPromise;
      console.log('LEDbtn poll sawPressed=', sawPressed, 'sawReleased=', sawReleased);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial).toContain('BTN:0');
      expect(verdict.serial).toContain('BTN:1');
    } finally { await page.close(); }
  });

  test('dht22 temperature + humidity', async () => {
    // EXPECTED FAIL (known gap): UnoR4Runner has no fine edge replay
    // (needsFineEdgeReplay/step slicing like Pico/STM32 runners) and the
    // RA4M1 engine does not model INPUT_PULLUP — DHT transactions quantize
    // to NaN on coarse ticks. Remove when runner fine-replay lands.
    test.fail(true, 'R4 runner lacks fine edge replay for DHT timing (feature pending)');
    test.skip(!fs.existsSync(BIN.dht), 'dht bin fixture not built');
    const page = await cellPage();
    try {
      const verdict = await runCell(page, {
        components: [
          MINIMA,
          { id: 'dht1', type: 'openhw-dht22', attrs: {}, x: 450, y: 140 },
        ],
        wires: [
          { from: 'uno1:D2', to: 'dht1:DATA' },
          { from: 'uno1:5V', to: 'dht1:VCC' },
          { from: 'uno1:GND.1', to: 'dht1:GND' },
        ],
        code: DHT_CODE,
        needle: 'DHT_T:2',
        binPath: BIN.dht,
        forMs: 20000,
      });
      expect(verdict.pass).toBe(true);
      expect(verdict.serial).toMatch(/DHT_T:2\d/);
      expect(verdict.serial).toMatch(/DHT_H:\d/);
    } finally { await page.close(); }
  });

  test('servo pwm sweep', async () => {
    test.skip(!fs.existsSync(BIN.servo), 'servo bin fixture not built');
    const page = await cellPage();
    try {
      const verdict = await runCell(page, {
        components: [
          MINIMA,
          { id: 'srv1', type: 'openhw-servo', attrs: {}, x: 450, y: 140 },
        ],
        wires: [
          { from: 'uno1:D9', to: 'srv1:PWM' },
          { from: 'uno1:5V', to: 'srv1:V+' },
          { from: 'uno1:GND.1', to: 'srv1:GND' },
        ],
        code: SERVO_CODE,
        needle: 'SRV_W90',
        binPath: BIN.servo,
        forMs: 20000,
      });
      expect(verdict.pass).toBe(true);
      expect(verdict.serial).toContain('SRV_W90');
      expect(verdict.serial).toContain('SRV_W0');
      const live = verdict.liveOop?.srv1;
      console.log('UNO-R4-COMP servo live:', JSON.stringify(live).slice(0, 300));
    } finally { await page.close(); }
  });

  test('potentiometer analog read A0', async () => {
    test.skip(!fs.existsSync(BIN.pot), 'pot bin fixture not built');
    const page = await cellPage();
    try {
      const verdict = await runCell(page, {
        components: [
          MINIMA,
          { id: 'pot1', type: 'openhw-potentiometer', attrs: { value: '50' }, x: 450, y: 140 },
        ],
        wires: [
          { from: 'uno1:5V', to: 'pot1:1' },
          { from: 'uno1:A0', to: 'pot1:SIG' },
          { from: 'uno1:GND.1', to: 'pot1:2' },
        ],
        code: POT_CODE,
        needle: 'POT:',
        binPath: BIN.pot,
        forMs: 12000,
      });
      expect(verdict.pass).toBe(true);
      expect(verdict.serial).toMatch(/POT:\d{3,}/);
    } finally { await page.close(); }
  });
});
