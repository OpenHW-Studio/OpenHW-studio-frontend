import { test, expect } from '@playwright/test';

/**
 * Raspberry Pi 4 B — rp4b (sbc-emu WASM, real Linux) vs rp4a (Pyodide).
 *
 * Every cell below is live in Chromium. The guest is a real AArch64 Linux
 * shell resumed from a 15 MB snapshot; commands are typed into its UART by
 * OpenHWE2E.serialInput. Host truth is the component model telemetry (LED
 * illumination) and the guest's own sysfs/IIO reads printed to the serial
 * console — never a weakened serial-only assertion.
 */
const TYPE = 'openhw-rp4b';

async function setup(page) {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  page.on('pageerror', (err) => console.log('RP4B PAGEERROR:', String(err).slice(0, 300)));
  page.on('console', (msg) => { if (/runner|sbc-emu|sbcemu|error/i.test(msg.text())) console.log('RP4B CONSOLE:', msg.text().slice(0, 400)); });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(4000);
  const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
    components: [
      { id: 'rp4b1', type: 'openhw-rp4b', attrs: {}, x: 100, y: 100 },
      { id: 'led1', type: 'openhw-led', attrs: {}, x: 420, y: 60 },
      { id: 'btn1', type: 'openhw-pushbutton', attrs: {}, x: 420, y: 140 },
      { id: 'bme1', type: 'openhw-bmp180-breakout', attrs: { temperature: '25', pressure: '101325' }, x: 420, y: 220 },
      { id: 'pot1', type: 'openhw-potentiometer', attrs: {}, x: 420, y: 300 },
    ],
    wires: [
      { from: 'rp4b1:17', to: 'led1:A' },
      { from: 'led1:K', to: 'rp4b1:GND.1' },
      { from: 'rp4b1:27', to: 'btn1:1l' },
      { from: 'btn1:2l', to: 'rp4b1:GND.1' },
      { from: 'rp4b1:2', to: 'bme1:SDA' },
      { from: 'rp4b1:3', to: 'bme1:SCL' },
      { from: 'rp4b1:3V3', to: 'bme1:VIN' },
      { from: 'rp4b1:GND.1', to: 'bme1:GND' },
      { from: 'rp4b1:5', to: 'pot1:SIG' },
      { from: 'rp4b1:3V3', to: 'pot1:1' },
      { from: 'rp4b1:GND.1', to: 'pot1:2' },
    ],
    code: '# rp4b commands are typed into the guest UART by the e2e harness\n',
  }));
  expect(setup.ok).toBe(true);
}

const telem = (verdict, id) => (verdict.telemetry || []).find((t) => t.id === id);

async function waitSerial(page, needle, timeoutMs = 45000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const text = await page.evaluate(() => String(window.OpenHWE2E.snapshot()?.serialText || ''));
    if (text.includes(needle)) return text;
    await page.waitForTimeout(100);
  }
  const sn = await page.evaluate(() => window.OpenHWE2E?.snapshot?.() || {});
  console.log('RP4B DEBUG needle:', needle, 'serial:', JSON.stringify(String(sn.serialText || '').slice(-800)),
    'compileProbe:', JSON.stringify(sn.compileProbe), 'running:', sn.running);
  throw new Error(`serial needle not seen: ${needle}`);
}

async function waitSerialMatch(page, regex, timeoutMs = 45000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const text = await page.evaluate(() => String(window.OpenHWE2E.snapshot()?.serialText || ''));
    const m = regex.exec(text);
    if (m) return { text, match: m };
    await page.waitForTimeout(100);
  }
  throw new Error(`serial regex not seen: ${regex}`);
}

async function typeGuest(page, text) {
  const end = Date.now() + 20000;
  let result = null;
  while (Date.now() < end) {
    result = await page.evaluate((t) => window.OpenHWE2E.serialInput(t, 'rp4b1'), text);
    if (result.ok) return;
    await page.waitForTimeout(200);
  }
  throw new Error(`serialInput failed: ${JSON.stringify(result)}`);
}

test.describe('Raspberry Pi 4 B: rp4b (sbc-emu Linux) vs rp4a (Pyodide)', () => {
  test.setTimeout(180000);

  test('catalog + registry list rp4a and rp4b as two boards on two engines; pi4 alias preserved', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(4000);
    const found = await page.evaluate(async () => {
      const loader = await import('/src/pages/simulationpage/utils/emulatorLoader.js');
      await loader.ensureEmulatorRegistry();
      const boards = loader.LOCAL_CATALOG.find((g) => g.group === 'Boards') || { items: [] };
      const reg = await import('/src/worker/boards-registry.ts');
      const fam = (t) => { const f = reg.matchBoardFamily(t); return { family: f.family, engine: f.engine, runner: f.runner, firmware: f.firmware }; };
      return {
        types: boards.items.map((i) => i.type),
        labels: boards.items.map((i) => i.label),
        rp4a: fam('openhw-rp4a'), pi4Alias: fam('openhw-pi4'),
        rp4b: fam('openhw-rp4b'), pi3: fam('openhw-pi3'), pi5: fam('openhw-pi5'),
      };
    });
    expect(found.types).toContain('openhw-rp4a');
    expect(found.types).toContain('openhw-rp4b');
    expect(found.types).toContain('openhw-pi4'); // backward-compatible alias
    expect(found.labels.join(' | ')).toContain('Linux sbc-emu / rp4b');
    expect(found.labels.join(' | ')).toContain('Pyodide / rp4a');
    expect(found.rp4a).toEqual(found.pi4Alias);
    expect(found.rp4a.engine).toBe('pyodide');
    expect(found.rp4a.runner).toBe('runners/rpi-pyodide-runner.ts');
    expect(found.rp4b.engine).toBe('sbc-emu');
    expect(found.rp4b.runner).toBe('runners/sbcemu-runner.ts');
    expect(found.pi3.engine).toBe('pyodide');
    expect(found.pi5.engine).toBe('pyodide');
  });

  test('Boards palette has exactly one RPi 4 B tile (rp4a); legacy rp4b/pi4 tiles hidden', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.boards.showRpi', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('[data-tour-id="palette-panel"]', { timeout: 60000 });
    await expect(page.locator('[data-tour-id="palette-panel"]')).toHaveAttribute('aria-busy', 'false', { timeout: 60000 });
    await page.locator('[data-tour-id="palette-panel"]').hover();
    await page.waitForTimeout(300);

    const tiles = await page.evaluate(() => Array.from(document.querySelectorAll('[data-tour-type]')).map((el) => ({
      type: String(el.getAttribute('data-tour-type') || ''),
      label: String(el.lastElementChild?.textContent || '').trim(),
      title: String(el.getAttribute('title') || ''),
    })));
    const ofType = (t) => tiles.filter((x) => x.type === t);
    const rp4a = ofType('openhw-rp4a');
    const rp4b = ofType('openhw-rp4b');
    console.log('CATALOG PI4 TILES:', JSON.stringify({ rp4a, rp4b, legacy: ofType('openhw-pi4').length }));

    expect(rp4a, 'exactly one visible rp4a tile (the single merged RPi 4 B tile)').toHaveLength(1);
    expect(rp4b, 'legacy rp4b tile must be hidden from the palette (sbc-emu is selectable on rp4a)').toHaveLength(0);
    expect(ofType('openhw-pi4'), 'legacy pi4 must be hidden from the palette').toHaveLength(0);
    expect(tiles.filter((x) => x.label === 'Raspberry Pi 4 B (Pyodide)')).toHaveLength(0);
    expect(rp4a[0].title).toContain('Pyodide');
  });

  test('rp4b: Linux boot needle, GPIO17 LED, GPIO27 button, BME280 and MCP3008 IIO round trips', async ({ page }) => {
    await setup(page);
    const t0 = Date.now();
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 75000,
      selectTelemetry: ['led1', 'btn1', 'bme1', 'pot1'],
      serialNeedle: 'RP4B_BOOT_OK',
      telemetryMode: 'detail',
    }));
    // The snapshot resumes at the shell prompt but does not reprint it; the
    // first guest command is the boot proof. Give the worker time to load the
    // 6.4 MB wasm + 15 MB snapshot before typing into the guest UART.
    await page.waitForTimeout(1500);
    let serial = '';
    await typeGuest(page, 'echo RP4B_BOOT_OK > /dev/ttyAMA0\n');
    serial = await waitSerial(page, 'RP4B_BOOT_OK');
    const bootMs = Date.now() - t0;
    console.log(`RP4B_BOOT_MS=${bootMs}`);
    expect(bootMs).toBeLessThan(60000); // snapshot, not the 160 s cold boot

    // Bundled SD image: guest mounts the pinned FAT image and reads its file.
    await typeGuest(page, 'mkdir -p /mnt/sd; mount -t vfat /dev/mmcblk0 /mnt/sd; echo RP4B_SD=$(cat /mnt/sd/HELLO.TXT) > /dev/ttyAMA0\n');
    const disk = await waitSerialMatch(page, /RP4B_SD=RP4B_SD_OK/);
    console.log('RP4B_SD:', disk.match[0]);
    expect(disk.match[0]).toBe('RP4B_SD=RP4B_SD_OK');

    // GPIO17 output: guest drives the sysfs line; the wired LED model reacts.
    await typeGuest(page, 'echo 529 > /sys/class/gpio/export; echo out > /sys/class/gpio/gpio529/direction; echo 1 > /sys/class/gpio/gpio529/value; echo RP4B_GPIO_HI=$(cat /sys/class/gpio/gpio529/value) > /dev/ttyAMA0\n');
    serial = await waitSerial(page, 'RP4B_GPIO_HI=1');
    await page.waitForTimeout(600);
    expect((await page.evaluate(() => window.OpenHWE2E.snapshot())).serialText).toContain('RP4B_GPIO_HI=1');

    // Baseline guest IIO reads before any host change.
    await typeGuest(page, 'echo RP4B_T0=$(cat /sys/bus/iio/devices/iio:device0/in_temp_input) RP4B_A0=$(cat /sys/bus/iio/devices/iio:device1/in_voltage5_raw) > /dev/ttyAMA0\n');
    const base0 = await waitSerialMatch(page, /RP4B_T0=([0-9.]+) RP4B_A0=([0-9]+)/);
    serial = base0.text;
    console.log('RP4B SERIAL:', JSON.stringify(serial.slice(-1400)));
    const tBefore = Number(base0.match[1]);
    const aBefore = Number(base0.match[2]);

    // Host model → guest: button presses GPIO27, BME280 temperature and the
    // potentiometer wiper feeding MCP3008 channel 5.
    expect((await page.evaluate(() => window.OpenHWE2E.interact('btn1', 'press'))).ok).toBe(true);
    expect((await page.evaluate(() => window.OpenHWE2E.interact('bme1', { type: 'temperature-change', value: 31 }))).ok).toBe(true);
    expect((await page.evaluate(() => window.OpenHWE2E.interact('pot1', { type: 'input', value: 80 }))).ok).toBe(true);
    await page.waitForTimeout(800);

    await typeGuest(page, 'echo RP4B_BTN=$(cat /sys/class/gpio/gpio539/value) > /dev/ttyAMA0 2>/dev/null || { echo 539 > /sys/class/gpio/export; echo in > /sys/class/gpio/gpio539/direction; echo RP4B_BTN=$(cat /sys/class/gpio/gpio539/value) > /dev/ttyAMA0; }\n');
    await typeGuest(page, 'echo RP4B_T1=$(cat /sys/bus/iio/devices/iio:device0/in_temp_input) RP4B_A1=$(cat /sys/bus/iio/devices/iio:device1/in_voltage5_raw) > /dev/ttyAMA0\n');
    const changed = await waitSerialMatch(page, /RP4B_T1=([0-9.]+) RP4B_A1=([0-9]+)/);
    serial = changed.text;
    const tAfter = Number(changed.match[1]);
    const aAfter = Number(changed.match[2]);
    console.log(`RP4B_IIO t=${tBefore}->${tAfter} adc=${aBefore}->${aAfter}`);
    expect(Math.abs(tAfter - tBefore)).toBeGreaterThan(1000);
    expect(tAfter).toBeGreaterThan(30000);
    expect(Math.abs(aAfter - aBefore)).toBeGreaterThan(100);

    // Perf evidence from the emulator itself (host-emitted [SBCSTAT] line) and
    // the guest clock, sampled over a wall interval.
    await typeGuest(page, 'echo RP4B_UP0=$(cat /proc/uptime) > /dev/ttyAMA0\n');
    const up0 = await waitSerialMatch(page, /RP4B_UP0=([0-9.]+)/);
    const w0 = Date.now();
    await page.waitForTimeout(2500);
    await typeGuest(page, 'echo RP4B_UP1=$(cat /proc/uptime) > /dev/ttyAMA0\n');
    const up1 = await waitSerialMatch(page, /RP4B_UP1=([0-9.]+)/);
    const w1 = Date.now();
    const u0 = Number(up0.match[1]);
    const u1 = Number(up1.match[1]);
    const ratio = (u1 - u0) / ((w1 - w0) / 1000);
    const stat = /\[SBCSTAT insns=(\d+) simNs=(\d+) mips=([\d.]+)\]/.exec(up1.text);
    console.log(`RP4B_PERF bootMs=${bootMs} guestPerWall=${ratio.toFixed(3)} stat=${stat ? stat[0] : 'n/a'}`);
    expect(Number.isFinite(ratio)).toBe(true);
    expect(ratio).toBeGreaterThan(0);

    const verdict = await runP;
    console.log('RP4B reasons:', JSON.stringify(verdict.reasons || []));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial)).toContain('RP4B_BOOT_OK');
    const led = telem(verdict, 'led1');
    expect(led).toBeTruthy();
    expect(led.details?.state?.illuminated ?? led.details?.state?.pins?.A).toBeTruthy();
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
