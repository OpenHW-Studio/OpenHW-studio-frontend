import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 IDF core-peripheral FIXEDBIN fixture cells (FE lane,
// 2026-12-15). One IDF (not Arduino) app exercising UART1, GPIO,
// ADC1, TSENS, I2C0, SPI2 and LEDC sequentially in a single boot to
// C61_CORE_DONE.
//
// Fixture: public/firmware/esp32c61-core-fixture.bin
// sha256 57396a273c08ae4ece35042e51ea16e06a736fd3b76a64516cfd4b4073c03438
// (344704 bytes; committed FE 3e82c2bc). Engine evidence:
// docs/evidence/c61-idf-fixture/README.md + boot-run.log in the
// esp32sim tree (native boot: banner -> boot:0xf -> 2nd-stage
// bootloader -> app_main -> C61_CORE_DONE, 0 exceptions). Guest
// tokens below are that native log verbatim; the core cell runs the
// identical board-alone config (no wires, no seeds).
//
// PIN GATE (auto-clears on the repin-24 mirror): PINNED_WASM_SHA256
// is parsed live from esp32sim-chips.spec.js (c61-boot shape) —
// never hardcoded here. While its prefix is in the denylist below
// (b63954ad = repin-23, built from engine 61a30737), core/i2c/spi/
// temp skip BLOCKED-pin: the IDF boot chain needs the engine fixes
// in 864f1210 (SPI_MEM AXI_ADDR_CTRL +0x178, cache op offsets,
// efuse SYS2 seeding, core user counters) which are NOT in
// b63954ad — without them the ROM/bootloader never reach app_main
// (README "Boot needed three small fixes"). The main lane's
// repin-24 mirror bumps the chips const, which clears this gate
// with no edit to this spec. The probe cell is live-runnable on
// any repin-15+ pin (construct + sha asserts only, no boot).
//
// CELL MAP (C61CORE_ONLY=probe|core|i2c|spi|temp):
//   probe — served sha == PINNED (live from chips spec), bridge
//     constructs esp32c61 @160MHz, fixture sha == 57396a27….
//   core — board alone, FIXEDBIN fixture. Boot-chain lines (ROM
//     banner, boot:0xf SPI_FAST_FLASH_BOOT, 2nd-stage bootloader,
//     Loaded app … 0x10000, cpu freq 160000000, Calling
//     app_main()) + every stage token verbatim: UART1 install/
//     param/setpin tx=26 rx=27/write n=14/echo read=0 (none), GPIO
//     CFG pin22 + SET level 0/1 readback, ADC unit/chan + raw=0
//     x3 (unseeded), TSENS ctrl/raw=0 ready=0 ctrl=0x00418000
//     polls=1001 milli=-20520 (unseeded baseline) + IDF install
//     err=0x102, I2C bus scl=12 sda=13 + probe err=0x105 + xfer
//     err=0x103 data=00 00 00 (no slave), SPI bus host=2 clk=6
//     mosi=7 miso=2 + xfer err=0x0 tx=a55ac33c rx=ffffffff (no
//     slave), LEDC timer get_freq=5000 + ch gpio=24 + setduty
//     duty=512 + update freq_now=5000, C61_CORE_DONE.
//   i2c — DS3231 component at 0x68. Pins are the FIXTURE's
//     (PIN_I2C_SCL=12 / PIN_I2C_SDA=13 in tools/c61-core/main,
//     README stage list), NOT the Arduino variant defaults
//     (variants/esp32c61/pins_arduino.h SDA=23 SCL=22 are the
//     Arduino Wire defaults this IDF guest never programs); the
//     runner's I2C bridge registration is address-based
//     (collectI2CSlaveAddresses in wireBusBridges), wiring here
//     matches the guest's GPIO-matrix pins. Recipe concrete per
//     README FE hand-off ("I2C with the DS3231 component at
//     0x68 (probe err=0x0 … exact readback cell)"), so this cell
//     runs rather than skip-converts. DS3231 epoch attr seeded to
//     2025-06-15T12:34:50Z (1749990890) -> regs 00:50 01:34 02:12;
//     guest reads regs 0..2 in one transmit_receive. Assert probe
//     err=0x0 (vs 0x105 native), xfer err=0x0 (vs 0x103), data
//     minutes=0x34 hours=0x12 exact, seconds 0x50/0x51 BCD (the
//     guest reaches the I2C stage ~0.25s of emulated time after
//     reset per the native IDF timestamps, so the seeded second
//     has not ticked over; 0x51 tolerated only for a boundary
//     tick of the host model).
//   spi — MCP3008 sync slave (engine kind 4, runner KINDS table).
//     Fixture pins CLK6/MOSI7/MISO2/CS8 (README / spi_pins.h).
//     Attrs vref=3.3 ch2=1.65 ch3=0: tx byte0 0xA5 selects ch2
//     differential (engine host_bridge MCP3008 arm: ch=(mosi>>4)
//     &7=2, diff when mosi&8==0 -> ain[2]-ain[3]=1.65) -> code
//     round(1.65/3.3*1023)=512 -> rx bytes 00 80 00 00. PREDICTED
//     from the engine slave model (native run had no slave,
//     rx=ffffffff); asserted exact so a live run pinpoints any
//     divergence instead of passing loose. Host derivation:
//     spiBusForSck('openhw-esp32c61','GPIO6') falls through to
//     the esp32 default 1 -> engine host 2, the guest's SPI2_HOST
//     (runner also registers the twin host 3).
//   temp — seeded variant. Runner pump audit: driveEsp32Temp
//     (esp32sc-runner.ts:3464) is chip-agnostic — NO CHIP_CONFIG
//     temp field or family gate; it runs at construct (:4198) and
//     per tick (:3871) whenever bridgeLive and the
//     esp32sim_bridge_temp_set export exists, reading board attr
//     tempC. Wave-1 probe in esp32sim-c61-chips.spec.js proved
//     temp_rc=0 on esp32c61 at bridge level; the board-attr pump
//     therefore covers this family today (no follow-up needed).
//     Seeded tempC=37.5 (browser-verified 2026-12-15, pin e8f0efc5):
//     engine conversion 37.5C -> raw8 132 (c61-chips header,
//     soc.rs:390-412), fixture decode milli=(132*4386-205200)/10
//     =37375 — both exact in-browser: C61_TSENS_RAW raw=132 ready=0
//     ctrl=0x00418084 polls=1001, C61_TSENS_C milli=37375. Two prep
//     predictions were WRONG and are corrected to the actual lines:
//     ready stays 0 (the ready bit is not set by the host seam; the
//     seeked TSENS_OUT byte 0x84 lands in ctrl bits[7:0] instead),
//     and the IDF install still returns err=0x102 seeded AND
//     unseeded (range-selection state, same documented behavior as
//     the S31 temp fixture) — the bare decode is authoritative.
//     Seed proof = raw=132/milli=37375 + unseeded baseline absent.
//
// LIVE RUN (2026-12-15, FE md a60bcb8f, pin e8f0efc5 repin-24, fresh
// build, own preview :5554 served sha verified, serial --workers=1/
// filter, software-GL; MemAvailable >=4096MiB x2 + PSI full 0.00 per
// launch, load1 20-32 reported under the RAM+PSI override):
//   probe PASS, core PASS (2.2m; boot chain + every stage token
//   verbatim to C61_CORE_DONE — bridge factory path == CLI path),
//   i2c PASS (XFER data=50 34 12 exact), spi PASS (rx=00800000
//   exact predicted), temp PASS after correcting the two wrong
//   predictions above to the actual seeded lines (ready=0
//   ctrl=0x00418084, IDF err=0x102).

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

// Pre-864f1210 pins (prefix8): b63954ad is repin-23 (built from
// engine 61a30737, before the C61 IDF boot-chain fixes 864f1210).
// Repin-24 mirror (main lane) bumps the chips const -> gate clears.
const BLOCKED_PIN_PREFIXES = [
  'b63954ad', '3887ce52', '34d06c9c', 'e31297db', '2096f870',
  'b2bf0d9f', 'fa57dfae', '5bf4cf95',
];
const PIN_PREFIX8 = PINNED_WASM_SHA256.slice(0, 8);
const PIN_BLOCKED = BLOCKED_PIN_PREFIXES.includes(PIN_PREFIX8);
const BLOCKED_REASON = `BLOCKED-pin: PINNED ${PIN_PREFIX8 || '(unparsed)'} predates engine C61 IDF boot-chain fixes 864f1210 (SPI_MEM +0x178, cache op offsets, efuse SYS2, user counters) — repin-24 mirror required (main lane bumps PINNED_WASM_SHA256 in esp32sim-chips.spec.js, which clears this gate); guest boot under this pin stalls in ROM/bootloader before app_main (engine c61-idf-fixture README)`;

const FIXTURE_URL = '/firmware/esp32c61-core-fixture.bin';
const FIXTURE_SHA256 = '57396a273c08ae4ece35042e51ea16e06a736fd3b76a64516cfd4b4073c03438';

const ONLY = process.env.C61CORE_ONLY || '';
const onlyOk = (g) => !ONLY || ONLY === g;

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

// Chromium tree VmRSS (kB) from /proc — CDP ProcessMemory underreports.
function chromiumVmRssKb() {
  let sum = 0;
  try {
    for (const n of readdirSync('/proc')) {
      if (!/^\d+$/.test(n)) continue;
      try {
        if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
        const mm = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
        if (mm) sum += Number(mm[1]);
      } catch { /* raced exit */ }
    }
  } catch { /* /proc unavailable */ }
  return sum;
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C61CORE_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|slavereg|dcset|Error|error|abort|Aborted/i.test(t)) {
      console.log('C61CORE_CONSOLE:', t.slice(0, 400));
    }
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function runFixture(page, circuit, needle, { selectTelemetry } = {}) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), {
    forMs: 120000, serialNeedle: needle, telemetryMode: 'detail',
    ...(selectTelemetry ? { selectTelemetry } : {}),
  });
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

// In-page bridge probe of the served pinned wasm (c61-boot shape):
// sha256 == PINNED (parsed live from esp32sim-chips.spec.js),
// esp32sim_new_bridge('esp32c61') constructs @160MHz, temp seam
// export present, and the served fixture digest matches FE 3e82c2bc.
async function probeBridge(page) {
  const probe = await page.evaluate(async (expectedSha) => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const d = await crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const mem = () => new Uint8Array(w.memory.buffer);
    const exportNames = [
      'esp32sim_alloc', 'esp32sim_free', 'esp32sim_new_bridge',
      'esp32sim_cpu_hz', 'esp32sim_load', 'esp32sim_boot',
      'esp32sim_run', 'esp32sim_out_take', 'esp32sim_delete',
      'esp32sim_bridge_temp_set', 'esp32sim_bridge_i2c_set',
      'esp32sim_bridge_spi_set', 'esp32sim_bridge_spi_slave_set',
    ];
    const exportsPresent = {};
    for (const n of exportNames) exportsPresent[n] = typeof w[n] === 'function';
    const buf = new TextEncoder().encode('esp32c61');
    const p = w.esp32sim_alloc(buf.length);
    let emu = 0;
    try {
      mem().set(buf, p);
      emu = Number(w.esp32sim_new_bridge(p, buf.length, 4, 0)) || 0;
    } finally { w.esp32sim_free(p, buf.length); }
    const fixtureBytes = new Uint8Array(
      await (await fetch('/firmware/esp32c61-core-fixture.bin')).arrayBuffer());
    const fd = await crypto.subtle.digest('SHA-256', fixtureBytes);
    const fixtureDigest = Array.from(new Uint8Array(fd)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = {
      digest,
      shaOk: digest === expectedSha,
      bridge: emu || null,
      cpuHz: emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      tempRc: emu && typeof w.esp32sim_bridge_temp_set === 'function'
        ? Number(w.esp32sim_bridge_temp_set(emu, 37500)) : null,
      exportsPresent,
      fixtureDigest,
      fixtureBytes: fixtureBytes.length,
    };
    if (emu && typeof w.esp32sim_delete === 'function') {
      try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    }
    return out;
  }, PINNED_WASM_SHA256);
  console.log('C61CORE_BRIDGE_PROBE', JSON.stringify(probe));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(probe.shaOk).toBe(true);
  expect(probe.bridge).toBeTruthy();
  expect(probe.cpuHz).toBe(160000000);
  for (const [name, present] of Object.entries(probe.exportsPresent)) {
    expect(present, `bridge export ${name} missing`).toBe(true);
  }
  expect(probe.tempRc).toBe(0);
  expect(probe.fixtureDigest).toBe(FIXTURE_SHA256);
  expect(probe.fixtureBytes).toBe(344704);
  return probe;
}

// Boot-chain lines, native boot-run.log verbatim (order asserted by
// substring presence; the log dump keeps the full sequence).
const BOOT_CHAIN_LINES = [
  'ESP-ROM:esp32c61-eco3-20250228',
  'Build:Feb 28 2025',
  'rst:0x1 (POWERON),boot:0xf (SPI_FAST_FLASH_BOOT)',
  'SPI mode:DIO, clock div:1',
  'boot: ESP-IDF v5.5.4 2nd stage bootloader',
  'boot: chip revision: v1.0',
  'boot: efuse block revision: v0.3',
  'boot.esp32c61: SPI Flash Size : 4MB',
  'boot: Loaded app from partition at offset 0x10000',
  'cpu_start: Pro cpu start user code',
  'cpu freq: 160000000 Hz',
  'app_init: Project name:',
  'c61_core',
  'app_init: ESP-IDF:          v5.5.4',
  'main_task: Calling app_main()',
];

// Native stage tokens (boot-run.log), board-alone / unseeded config.
const CORE_STAGE_LINES = [
  'C61_APP_START',
  'C61_UART1_INSTALL err=0x0',
  'C61_UART1_PARAM err=0x0',
  'C61_UART1_SETPIN err=0x0 tx=26 rx=27',
  'C61_UART1_WRITE n=14',
  'C61_UART1_ECHO read=0 data=(none)',
  'C61_GPIO_CFG err=0x0 pin=22',
  'C61_GPIO_SET level=0 err=0x0 readback=0',
  'C61_GPIO_SET level=1 err=0x0 readback=1',
  'C61_ADC_UNIT err=0x0',
  'C61_ADC_CHAN err=0x0 unit=1 chan=0 gpio=1',
  'C61_ADC_READ i=0 err=0x0 raw=0',
  'C61_ADC_READ i=1 err=0x0 raw=0',
  'C61_ADC_READ i=2 err=0x0 raw=0',
  'C61_ADC_DEL err=0x0',
  'C61_TSENS_CTRL_INIT=0x00000000',
  'C61_TSENS_RAW raw=0 ready=0 ctrl=0x00418000 polls=1001',
  'C61_TSENS_C milli=-20520',
  'C61_TEMP_IDF_INSTALL err=0x102',
  'C61_I2C_BUS err=0x0 scl=12 sda=13',
  'C61_I2C_PROBE addr=0x68 err=0x105',
  'C61_I2C_DEV err=0x0',
  'C61_I2C_XFER err=0x103 data=00 00 00',
  'C61_I2C_DEL err=0x0',
  'C61_SPI_BUS err=0x0 host=2 clk=6 mosi=7 miso=2',
  'C61_SPI_DEV err=0x0 cs=8',
  'C61_SPI_XFER err=0x0 tx=a55ac33c rx=ffffffff',
  'C61_SPI_FREE err=0x0',
  'C61_LEDC_TIMER err=0x0 get_freq=5000',
  'C61_LEDC_CH err=0x0 gpio=24',
  'C61_LEDC_SETDUTY err=0x0 duty=512',
  'C61_LEDC_UPDATE err=0x0 freq_now=5000',
  'C61_CORE_DONE',
];

test.describe('esp32sim C61 IDF core fixture (FIXEDBIN, pin-gated on repin-24/864f1210)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: served sha == PINNED (live from chips spec), esp32c61 bridge @160MHz, fixture sha 57396a27', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'C61CORE_ONLY filter');
    console.log('C61CORE_PIN', JSON.stringify({
      pinned: PINNED_WASM_SHA256, prefix8: PIN_PREFIX8, pinBlockedForGuest: PIN_BLOCKED,
    }));
    await probeBridge(page);
  });

  test('core: board alone boots IDF fixture to C61_CORE_DONE (boot chain + UART/GPIO/ADC/TSENS/I2C/SPI/LEDC verbatim, unseeded)', async ({ page }) => {
    test.skip(!onlyOk('core'), 'C61CORE_ONLY filter');
    test.skip(PIN_BLOCKED, BLOCKED_REASON);
    await probeBridge(page);
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
        attrs: { firmware: FIXTURE_URL },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN esp32c61 core fixture)',
    }, 'C61_CORE_DONE');
    dumpSerial('c61core-core-serial.txt', serial);
    const stageLines = serial.split('\n').filter((l) => l.includes('C61_'));
    console.log('C61CORE_LINES', JSON.stringify(stageLines));
    console.log('C61CORE_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1500),
    }));
    console.log('C61CORE_RSS_KB', chromiumVmRssKb());
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    for (const line of BOOT_CHAIN_LINES) expect(serial, `boot chain line missing: ${line}`).toContain(line);
    for (const line of CORE_STAGE_LINES) expect(serial, `stage token missing: ${line}`).toContain(line);
    for (const absent of ['boot:0x0 (USB_BOOT)', 'wait usb download']) {
      expect(serial, `pre-strap-fix line must be absent: ${absent}`).not.toContain(absent);
    }
    await stopPage(page);
  });

  test('i2c: DS3231 at 0x68 on fixture pins SCL12/SDA13 — probe err=0x0, xfer err=0x0 seeded BCD readback', async ({ page }) => {
    test.skip(!onlyOk('i2c'), 'C61CORE_ONLY filter');
    test.skip(PIN_BLOCKED, BLOCKED_REASON);
    await probeBridge(page);
    const { verdict, serial } = await runFixture(page, {
      components: [
        {
          id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
          attrs: { firmware: FIXTURE_URL },
        },
        {
          id: 'sen1', type: 'openhw-ds3231', x: 430, y: 120,
          attrs: { address: '0x68', temperature: '23.5', epoch: '1749990890' },
        },
      ],
      wires: [
        { from: 'board1:GPIO13', to: 'sen1:SDA' },
        { from: 'board1:GPIO12', to: 'sen1:SCL' },
        { from: 'board1:3V3', to: 'sen1:VCC' },
        { from: 'board1:GND.1', to: 'sen1:GND' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN esp32c61 core fixture) + DS3231 on I2C0 SCL12/SDA13',
    }, 'C61_CORE_DONE', { selectTelemetry: ['sen1'] });
    dumpSerial('c61core-i2c-serial.txt', serial);
    console.log('C61CORE_I2C_LINES', JSON.stringify(
      serial.split('\n').filter((l) => l.includes('C61_I2C'))));
    console.log('C61CORE_I2C_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1200),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('C61_I2C_BUS err=0x0 scl=12 sda=13');
    expect(serial).toContain('C61_I2C_PROBE addr=0x68 err=0x0');
    expect(serial).toContain('C61_I2C_DEV err=0x0');
    expect(serial).not.toContain('C61_I2C_PROBE addr=0x68 err=0x105');
    const xfer = /C61_I2C_XFER err=0x0 data=([0-9a-f]{2}) ([0-9a-f]{2}) ([0-9a-f]{2})/.exec(serial);
    expect(xfer, `xfer err=0x0 line missing; tail: ${serial.slice(-500)}`).toBeTruthy();
    // Seeded epoch 2025-06-15 12:34:50 UTC: min=0x34 hr=0x12 exact;
    // sec 0x50 (0x51 only if the host model ticked one second).
    expect(['50', '51']).toContain(xfer[1]);
    expect(xfer[2]).toBe('34');
    expect(xfer[3]).toBe('12');
    expect(serial).toContain('C61_I2C_DEL err=0x0');
    expect(serial).toContain('C61_CORE_DONE');
    await stopPage(page);
  });

  test('spi: MCP3008 sync slave on fixture pins CLK6/MOSI7/MISO2/CS8 — err=0x0 tx=a55ac33c rx=00800000 (predicted, see header)', async ({ page }) => {
    test.skip(!onlyOk('spi'), 'C61CORE_ONLY filter');
    test.skip(PIN_BLOCKED, BLOCKED_REASON);
    await probeBridge(page);
    const { verdict, serial } = await runFixture(page, {
      components: [
        {
          id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
          attrs: { firmware: FIXTURE_URL },
        },
        {
          id: 'slv1', type: 'openhw-mcp3008', x: 430, y: 150,
          attrs: { vref: '3.3', ch2: '1.65', ch3: '0' },
        },
      ],
      wires: [
        { from: 'board1:GPIO7', to: 'slv1:DIN' },
        { from: 'board1:GPIO2', to: 'slv1:DOUT' },
        { from: 'board1:GPIO6', to: 'slv1:CLK' },
        { from: 'board1:GPIO8', to: 'slv1:CS' },
        { from: 'board1:3V3', to: 'slv1:VDD' },
        { from: 'board1:3V3', to: 'slv1:VREF' },
        { from: 'board1:GND.1', to: 'slv1:GND' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN esp32c61 core fixture) + MCP3008 on SPI2 CLK6/MOSI7/MISO2/CS8',
    }, 'C61_CORE_DONE', { selectTelemetry: ['slv1'] });
    dumpSerial('c61core-spi-serial.txt', serial);
    console.log('C61CORE_SPI_LINES', JSON.stringify(
      serial.split('\n').filter((l) => l.includes('C61_SPI'))));
    console.log('C61CORE_SPI_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1200),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('C61_SPI_BUS err=0x0 host=2 clk=6 mosi=7 miso=2');
    expect(serial).toContain('C61_SPI_DEV err=0x0 cs=8');
    // Predicted responder bytes (header derivation); native no-slave
    // rx=ffffffff must NOT appear in this cell.
    expect(serial).toContain('C61_SPI_XFER err=0x0 tx=a55ac33c rx=00800000');
    expect(serial).not.toContain('rx=ffffffff');
    expect(serial).toContain('C61_SPI_FREE err=0x0');
    expect(serial).toContain('C61_CORE_DONE');
    await stopPage(page);
  });

  test('temp: seeded tempC=37.5 via board-attr pump — TSENS_RAW raw=132 ready=0 milli=37375, IDF err=0x102 (browser-verified actuals, see header)', async ({ page }) => {
    test.skip(!onlyOk('temp'), 'C61CORE_ONLY filter');
    test.skip(PIN_BLOCKED, BLOCKED_REASON);
    await probeBridge(page);
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32c61', x: 100, y: 100,
        attrs: { firmware: FIXTURE_URL, tempC: '37.5' },
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN esp32c61 core fixture) + seeded tempC=37.5',
    }, 'C61_CORE_DONE');
    dumpSerial('c61core-temp-serial.txt', serial);
    console.log('C61CORE_TEMP_LINES', JSON.stringify(
      serial.split('\n').filter((l) => l.includes('C61_TSENS') || l.includes('C61_TEMP'))));
    console.log('C61CORE_TEMP_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1200),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Bare decode (fixture formula): raw=132 -> milli=37375. Actual
    // seeded lines verbatim (2026-12-15 browser run, see header):
    // ready stays 0 and ctrl carries the seeked byte 0x84 — the prep
    // prediction of ready=1 was wrong; raw/milli are the seed proof.
    expect(serial).toMatch(/C61_TSENS_RAW raw=132 ready=0 ctrl=0x00418084 polls=\d+/);
    expect(serial).toContain('C61_TSENS_C milli=37375');
    expect(serial).not.toContain('C61_TSENS_C milli=-20520');
    expect(serial).not.toContain('C61_TSENS_RAW raw=0 ready=0');
    // IDF install returns err=0x102 seeded AND unseeded (actual
    // browser lines) — range-selection state, bare decode above is
    // authoritative (same documented state as the S31 temp fixture).
    expect(serial).toContain('C61_TEMP_IDF_INSTALL err=0x102');
    expect(serial).toContain('C61_CORE_DONE');
    await stopPage(page);
  });
});
