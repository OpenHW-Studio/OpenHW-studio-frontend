import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 bridge SPI slaves (MCP3008 / MFRC522 / NRF24L01 / CC1101),
// one wired slave per circuit, mirroring esp32sim-s31-spislaves.spec.js
// (PASSed live on repin-25 1b9ae4e5) and esp32-spi-slaves-chips.spec.js.
// Guest: tools/c61-spislaves (engine docs/evidence/c61-spislaves-fixture/),
// GP-SPI2 mode 0 @1 MHz polling, manual CS GPIO8 held low across each
// frame, pins CLK6/MOSI7/MISO2/CS8 (C61 GP-SPI2 native set, proven C61
// SDSPI wiring). Every boot runs all four stages; unwired stages clock
// at the attached slave and print verbatim garbage by design (native
// unconnected = floating 0xff, codes MCP3008:1023 / MFRC_VER:ff etc.),
// so each cell asserts ONLY its wired device's tokens + its stage's
// err=0x0 lines + SPISLAVE_DONE.
// Fixture: public/firmware/esp32c61-spislaves-fixture.bin
// sha256 c0787d98536152c0d807dd5c4bf754381d5b5e7aa88e5a3410ab3d02dc751e45
// (273344 bytes, merged; engine docs/evidence/c61-spislaves-fixture/).
// PINNED_WASM_SHA256 parsed live from esp32sim-chips.spec.js, never
// hardcoded here (repin-27 ccdb5f69 at first draft, base md d891d4b9).
// Recipes per evidence README "FE-cell recipes":
//  - MCP3008 openhw-mcp3008 attrs {vref:'3.3',ch2:'1.65'}:
//      GPIO7->DIN GPIO6->CLK GPIO2->DOUT GPIO8->CS 3V3->VDD 3V3->VREF
//      GND.1->GND; tokens MCP3008_1:512 / MCP3008:512 (decimal %u),
//      code=512 lines tx=28ffff rx=008000.
//  - MFRC522 openhw-mfrc522:
//      GPIO7->MOSI GPIO6->SCK GPIO2->MISO GPIO8->SDA 3V3->3V3
//      3V3->RST (steady high; guest has no RST pin, bridge registration
//      ignores RST — same choice as the live S31 cell) GND.1->GND;
//      tokens MFRC_VER:92 MFRC_RST_VER:92 (%02x).
//  - NRF24 openhw-nrf24l01:
//      GPIO7->MOSI GPIO6->SCK GPIO2->MISO GPIO8->CSN 3V3->VCC
//      GND.1->GND (CE unwired/low; register reads answer regardless in
//      the bridge model); tokens NRF_STATUS:0e NRF_CFG:08
//      NRF_STAT07:0e (%02x).
//  - CC1101 openhw-cc1101:
//      GPIO7->MOSI GPIO6->SCK GPIO2->MISO GPIO8->CSN 3V3->VCC
//      GND.1->GND; tokens CC_VERSION:14 CC_MARC:01 (IDLE) (%02x).
// Bridge: esp32sc runner wireBusBridges derives (host, cs=8) from the
// CS/SCK wires and registers the kind on both GP-SPI hosts 2 and 3, so
// the guest's SPI2 frames dispatch synchronously to the engine slave.
// MCP3008 lesson (S31 lane): do NOT assert JS model channel/code state
// (multi-stage guest clocks later stages through the wired slave and
// overwrites it); assert guest rx/code lines + slavereg rc=0 only.
// LIVE PASS 2026-12-16 (repin-27 pin ccdb5f69, base md d891d4b9; own
// preview :5611 strictPort, served wasm sha verified ccdb5f69 over
// HTTP, fresh rm -rf dist build green 1m38s with dist wasm/fixture
// shas verified + version.json reverted, software-GL env (mesa
// swrast + lvp ICD verified), TMPDIR=<wt>/.tmp-vitest, backend
// :5000 healthy (no relaunch), serial
// C61SPI_ONLY=probe|mcp3008|mfrc522|nrf24|cc1101 --workers=1; gates
// per launch >=4096 MiB x2 + PSI-full-avg10 <=2 (build 4622/5072
// MiB PSI 0.02/0.01 load1 18.84/18.53; probe 6730/6696 PSI
// 0.09/0.25 load1 18.93; mcp waited out a 3825/3726 MiB dip then
// 8541/8335 PSI 0.00 load1 11.10; mfrc 7310/7365 PSI 0.00 load1
// 11.17; nrf24 6778/6651 PSI 0.05/0.04 load1 11.68/11.07; cc1101
// 6216/6483 PSI 0.00 load1 12.11 — loads reported honestly):
//   PASS probe (5.0s test; digest ccdb5f69 shaOk=true, bridge
//        1998752 @160MHz, spi_slave_set export present,
//        fixtureDigest c0787d98…e45 273344 bytes).
//   PASS mcp3008 (2.2m; slavereg mcp3008 kind=4 rc=0 cs=8 host=2):
//        MCP3_RDY err=0x0 tx=28ffff rx=008000 code=512 x2,
//        MCP3008_1:512 / MCP3008:512, SPISLAVE_DONE. JS model
//        state logged only (channel=3 code=0 lastFrame=[181,255]
//        overwritten by later stages, per S31 lesson).
//   PASS mfrc522 (2.2m; slavereg kind=1 rc=0):
//        MFRC_VER err=0x0 tx=eeff rx=0092 ver=0x92 / MFRC_VER:92,
//        MFRC_RST_VER rx=0092 / MFRC_RST_VER:92, SPISLAVE_DONE.
//   PASS nrf24 (2.2m; slavereg kind=2 rc=0):
//        NRF_CFG err=0x0 tx=00ff rx=0e08 stat=0x0e cfg=0x08,
//        NRF_STATUS:0e / NRF_CFG:08; NRF_STAT07 rx=0e0e reg07=0x0e /
//        NRF_STAT07:0e, SPISLAVE_DONE.
//   PASS cc1101 (2.2m; slavereg kind=3 rc=0):
//        CC_VERSION err=0x0 tx=b1ff rx=ff14 ver=0x14 / CC_VERSION:14,
//        CC_MARC err=0x0 tx=b5ff rx=ff01 marc=0x01 / CC_MARC:01,
//        SPISLAVE_DONE.
// Unwired stages clock garbage at the attached slave by design (e.g.
// MCP3008 stage reads code=1023/float on the CC1101 circuit, MFRC
// ver=0xc1 on the MCP3008 circuit) — only the wired device's tokens
// are asserted, per cell.
// Env: C61SPI_ONLY=probe|mcp3008|mfrc522|nrf24|cc1101 (serial --workers=1).

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

const FIXTURE_SHA256 = 'c0787d98536152c0d807dd5c4bf754381d5b5e7aa88e5a3410ab3d02dc751e45';
const FIXTURE_BYTES = 273344;

const ONLY = process.env.C61SPI_ONLY || '';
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

function hexAfter(serial, label) {
  const m = new RegExp(`${label}:([0-9A-Fa-f]+)`).exec(String(serial || ''));
  return m ? parseInt(m[1], 16) : NaN;
}
function decAfter(serial, label) {
  const m = new RegExp(`${label}(\\d+)`).exec(String(serial || ''));
  return m ? Number(m[1]) : NaN;
}
const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || t?.details?.metrics?.state || {};
};

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C61SPI_PAGEERROR:', String(e.message || e).slice(0, 300)));
  page.on('console', (m) => {
    const t = m.text();
    if (/slavereg|Esp32ScRunner|esp32sim_boot|spidbg|Error|abort/i.test(t)) {
      console.log('C61SPI_CONSOLE:', t.slice(0, 400));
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

async function runFixture(page, circuit) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(() => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: 'SPISLAVE_DONE', telemetryMode: 'detail', selectTelemetry: ['slv1'],
  }));
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

// In-page bridge probe of the served pinned wasm (c61-media shape):
// sha256 == PINNED (parsed live), esp32sim_new_bridge('esp32c61') @160MHz,
// bridge_spi_slave_set export present, served fixture digest == NOTICE.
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
      'esp32sim_bridge_spi_slave_set',
    ];
    const exportsPresent = {};
    for (const n of exportNames) exportsPresent[n] = typeof w[n] === 'function';
    const buf = new TextEncoder().encode('esp32c61');
    const p = typeof w.esp32sim_alloc === 'function' ? w.esp32sim_alloc(buf.length) : 0;
    let emu = 0;
    try {
      if (p && typeof w.esp32sim_new_bridge === 'function') {
        mem().set(buf, p);
        emu = Number(w.esp32sim_new_bridge(p, buf.length, 4, 0)) || 0;
      }
    } finally { if (p) w.esp32sim_free(p, buf.length); }
    const fixtureBytes = new Uint8Array(
      await (await fetch('/firmware/esp32c61-spislaves-fixture.bin')).arrayBuffer());
    const fd = await crypto.subtle.digest('SHA-256', fixtureBytes);
    const fixtureDigest = Array.from(new Uint8Array(fd)).map((b) => b.toString(16).padStart(2, '0')).join('');
    const out = {
      digest,
      shaOk: digest === expectedSha,
      bridge: emu || null,
      cpuHz: emu && typeof w.esp32sim_cpu_hz === 'function' ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0,
      exportsPresent,
      fixtureDigest,
      fixtureBytes: fixtureBytes.length,
    };
    if (emu && typeof w.esp32sim_delete === 'function') {
      try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    }
    return out;
  }, PINNED_WASM_SHA256);
  console.log('C61SPI_BRIDGE_PROBE', JSON.stringify(probe));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(probe.shaOk).toBe(true);
  expect(probe.bridge).toBeTruthy();
  expect(probe.cpuHz).toBe(160000000);
  for (const [name, present] of Object.entries(probe.exportsPresent)) {
    expect(present, `bridge export ${name} missing`).toBe(true);
  }
  expect(probe.fixtureDigest).toBe(FIXTURE_SHA256);
  expect(probe.fixtureBytes).toBe(FIXTURE_BYTES);
  return probe;
}

// Per-device circuits (README recipes). b = 'board1', slv = 'slv1'.
function circuitFor(dev) {
  const b = 'board1';
  const base = {
    components: [
      {
        id: b, type: 'openhw-esp32c61', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32c61-spislaves-fixture.bin' },
      },
      { id: 'slv1', type: dev.type, attrs: dev.attrs || {}, x: 450, y: 150 },
    ],
    wires: dev.wires(b),
    code: '// fixed IDF firmware (FIXEDBIN)',
  };
  return base;
}

const DEVICES = [
  {
    key: 'mcp3008', type: 'openhw-mcp3008', attrs: { vref: '3.3', ch2: '1.65' },
    wires: (b) => [
      { from: `${b}:GPIO7`, to: 'slv1:DIN' }, { from: `${b}:GPIO6`, to: 'slv1:CLK' },
      { from: `${b}:GPIO2`, to: 'slv1:DOUT' }, { from: `${b}:GPIO8`, to: 'slv1:CS' },
      { from: `${b}:3V3`, to: 'slv1:VDD' }, { from: `${b}:3V3`, to: 'slv1:VREF' },
      { from: `${b}:GND.1`, to: 'slv1:GND' },
    ],
    check: (serial, verdict) => {
      expect(serial).toContain('MCP3_RDY err=0x0');
      expect(serial).toContain('code=512');
      expect(decAfter(serial, 'MCP3008_1:')).toBe(512);
      expect(decAfter(serial, 'MCP3008:')).toBe(512);
      // JS-model state is NOT asserted here (S31 lane lesson): this
      // guest runs all stages against the one wired slave, so the
      // MFRC/NRF/CC frames clock garbage through the MCP3008 model
      // afterwards and overwrite channel/code. The engine slave's
      // host truth is the guest's own rx/code=512 lines above;
      // state is logged only.
      const st = stateOf(verdict, 'slv1');
      console.log('C61SPI_MCP_STATE', JSON.stringify(st));
    },
  },
  {
    key: 'mfrc522', type: 'openhw-mfrc522', attrs: {},
    wires: (b) => [
      { from: `${b}:GPIO7`, to: 'slv1:MOSI' }, { from: `${b}:GPIO6`, to: 'slv1:SCK' },
      { from: `${b}:GPIO2`, to: 'slv1:MISO' }, { from: `${b}:GPIO8`, to: 'slv1:SDA' },
      { from: `${b}:3V3`, to: 'slv1:3V3' }, { from: `${b}:3V3`, to: 'slv1:RST' },
      { from: `${b}:GND.1`, to: 'slv1:GND' },
    ],
    check: (serial) => {
      expect(serial).toContain('MFRC_VER err=0x0');
      expect(serial).toContain('MFRC_RST_VER err=0x0');
      expect(hexAfter(serial, 'MFRC_VER')).toBe(0x92);
      expect(hexAfter(serial, 'MFRC_RST_VER')).toBe(0x92);
    },
  },
  {
    key: 'nrf24', type: 'openhw-nrf24l01', attrs: {},
    wires: (b) => [
      { from: `${b}:GPIO7`, to: 'slv1:MOSI' }, { from: `${b}:GPIO6`, to: 'slv1:SCK' },
      { from: `${b}:GPIO2`, to: 'slv1:MISO' }, { from: `${b}:GPIO8`, to: 'slv1:CSN' },
      { from: `${b}:3V3`, to: 'slv1:VCC' }, { from: `${b}:GND.1`, to: 'slv1:GND' },
    ],
    check: (serial) => {
      expect(serial).toContain('NRF_CFG err=0x0');
      expect(serial).toContain('NRF_STAT07 err=0x0');
      expect(hexAfter(serial, 'NRF_STATUS')).toBe(0x0e);
      expect(hexAfter(serial, 'NRF_CFG')).toBe(0x08);
      expect(hexAfter(serial, 'NRF_STAT07')).toBe(0x0e);
    },
  },
  {
    key: 'cc1101', type: 'openhw-cc1101', attrs: {},
    wires: (b) => [
      { from: `${b}:GPIO7`, to: 'slv1:MOSI' }, { from: `${b}:GPIO6`, to: 'slv1:SCK' },
      { from: `${b}:GPIO2`, to: 'slv1:MISO' }, { from: `${b}:GPIO8`, to: 'slv1:CSN' },
      { from: `${b}:3V3`, to: 'slv1:VCC' }, { from: `${b}:GND.1`, to: 'slv1:GND' },
    ],
    check: (serial) => {
      expect(serial).toContain('CC_VERSION err=0x0');
      expect(serial).toContain('CC_MARC err=0x0');
      expect(hexAfter(serial, 'CC_VERSION')).toBe(0x14);
      expect(hexAfter(serial, 'CC_MARC')).toBe(0x01);
    },
  },
];

test.describe('ESP32-C61 bridge SPI slaves (FIXEDBIN spislaves fixture, one slave per circuit)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: served sha == PINNED (live), esp32c61 bridge @160MHz, spi_slave_set export, fixture sha', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'C61SPI_ONLY filter');
    console.log('C61SPI_PIN', JSON.stringify({ pinned: PINNED_WASM_SHA256 }));
    await probeBridge(page);
  });

  for (const dev of DEVICES) {
    test(`openhw-esp32c61 SPI slave ${dev.key} (${dev.type}) exact stage tokens`, async ({ page }) => {
      test.skip(!onlyOk(dev.key), 'C61SPI_ONLY filter');
      await probeBridge(page);
      const { verdict, serial } = await runFixture(page, circuitFor(dev));
      dumpSerial(`c61spislave-${dev.key}-serial.txt`, serial);
      const stageLines = serial.split('\n').filter((l) =>
        /SPISLAVE_|MCP3_|MCP3008|MFRC_|NRF_|CC_/.test(l));
      console.log(`C61SPI_LINES_${dev.key.toUpperCase()}`, JSON.stringify(stageLines));
      console.log(`C61SPI_VERDICT_${dev.key.toUpperCase()}`, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-1200),
      }));
      console.log('C61SPI_RSS_KB', chromiumVmRssKb());
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(serial).toContain('SPISLAVE_DONE');
      dev.check(serial, verdict);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
