import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'fs';

// Bridge SPI slaves (MFRC522 / NRF24L01 / CC1101 / MCP3008) across chips.
// The esp32sc runner's wireBusBridges() registers a synchronous in-engine
// slave per wired component (esp32sim_bridge_spi_slave_set, kinds 1-4) for
// every chip it boots; the engine-only proof lives in
// sperte/esp32sim/wasm/src/host_bridge.rs (spi_slave_* tests) and the
// classic browser proof in esp32-catalog-sweep.spec.js (spi-b MCP3008,
// spi-c MFRC522/NRF24/CC1101). This file is the per-chip browser matrix:
// one isolated slave per circuit (sole-candidate CS dispatch), backend
// compiled Arduino sketch, exact register readbacks asserted from the
// guest serial — the readback IS the synchronous slave's answer.
//
// Filters: SPI_CHIP_ONLY=s3,c3,c6,classic SPI_SLAVE_ONLY=mfrc522,nrf24l01,cc1101,mcp3008

const CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', fqbn: 'esp32:esp32:esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3', fqbn: 'esp32:esp32:esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6', fqbn: 'esp32:esp32:esp32c6' },
  { key: 'classic', type: 'openhw-esp32sc', fqbn: 'esp32:esp32:esp32' },
];
const onlyChips = (process.env.SPI_CHIP_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const onlySlaves = (process.env.SPI_SLAVE_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const CASES = onlyChips.length ? CHIPS.filter((c) => onlyChips.includes(c.key)) : CHIPS;

// SPI bus: SCK=12 MISO=13 MOSI=14 CS=15 (manual CS, SPI.begin(12,13,14,15)
// as in esp32sim-chips.spec.js MATRIX_CODE, proven on S3/C3/C6).
const HEAD = [
  '#include <SPI.h>',
  'void setup(){ Serial.begin(115200); pinMode(15,OUTPUT); digitalWrite(15,HIGH); pinMode(16,OUTPUT);',
];
const SPI_BEGIN = 'SPI.begin(12,13,14,15); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(100);';

const SLAVE_CODE = {
  mfrc522: [
    ...HEAD, 'digitalWrite(16,HIGH);',
    SPI_BEGIN,
    // VersionReg 0x37 read: addr ((0x37<<1)&0x7E)|0x80 = 0xEE, value on 2nd byte.
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0xEE); uint8_t ver=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("MFRC_VER:"); Serial.println(ver,HEX);',
    // TxModeReg 0x12 round-trip: write 0xAB (addr 0x24), read back (addr 0xA4).
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x24); SPI.transfer(0xAB); digitalWrite(15,HIGH); delay(80);',
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0xA4); uint8_t txm=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("MFRC_TXMODE:"); Serial.println(txm,HEX);',
    'Serial.println("MFRC_DONE"); }',
    'void loop(){delay(1000);}',
  ].join('\n'),
  nrf24l01: [
    ...HEAD, 'digitalWrite(16,LOW);',
    SPI_BEGIN,
    // STATUS is returned on the command byte; CONFIG (reg 0x00) on the next.
    'digitalWrite(15,LOW); delay(60); uint8_t st=SPI.transfer(0x00); uint8_t cfg=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("NRF_STATUS:"); Serial.print(st,HEX); Serial.print(" CFG1:"); Serial.println(cfg,HEX);',
    // W_REGISTER CONFIG (0x20) = 0x0E, then read back (R_REGISTER 0x00).
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x20); SPI.transfer(0x0E); digitalWrite(15,HIGH); delay(80);',
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x00); uint8_t cfg2=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("NRF_CFG2:"); Serial.println(cfg2,HEX);',
    // W_REGISTER RF_CH (0x25) = 0x28, then read back (0x05).
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x25); SPI.transfer(0x28); digitalWrite(15,HIGH); delay(80);',
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x05); uint8_t rfch=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("NRF_RFCH:"); Serial.println(rfch,HEX);',
    'Serial.println("NRF_DONE"); }',
    'void loop(){delay(1000);}',
  ].join('\n'),
  cc1101: [
    ...HEAD, 'digitalWrite(16,LOW);',
    SPI_BEGIN,
    // SIDLE strobe (0x36) in its own CS frame.
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x36); digitalWrite(15,HIGH); delay(80);',
    // Write reg 0x18 = 0x5A.
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x18); SPI.transfer(0x5A); digitalWrite(15,HIGH); delay(80);',
    // MARCSTATE (0x35) read: addr 0xB5, value on 2nd byte. IDLE = 0x01.
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0xB5); uint8_t marc=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("CC_MARC:"); Serial.println(marc,HEX);',
    // Read reg 0x18 back: addr 0x98.
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x98); uint8_t r18=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("CC_REG18:"); Serial.println(r18,HEX);',
    // SRX strobe (0x34) -> MARCSTATE RX = 0x0D; SIDLE (0x36) -> IDLE = 0x01.
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x34); digitalWrite(15,HIGH); delay(80);',
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0xB5); uint8_t marcrx=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("CC_MARC_RX:"); Serial.println(marcrx,HEX);',
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0x36); digitalWrite(15,HIGH); delay(80);',
    'digitalWrite(15,LOW); delay(60); SPI.transfer(0xB5); uint8_t marc2=SPI.transfer(0xFF); digitalWrite(15,HIGH); delay(80);',
    'Serial.print("CC_MARC_IDLE2:"); Serial.println(marc2,HEX);',
    'Serial.println("CC_DONE"); }',
    'void loop(){delay(1000);}',
  ].join('\n'),
  mcp3008: [
    '#include <SPI.h>',
    'int rd3008(){ digitalWrite(15,LOW); delay(60); SPI.transfer(0x28); uint8_t b2=SPI.transfer(0xFF); uint8_t b3=SPI.transfer(0xFF); delay(30); digitalWrite(15,HIGH); delay(80); return (b2<<2)|(b3>>6); }',
    'void setup(){ Serial.begin(115200); Serial.println("MCP_RDY"); pinMode(15,OUTPUT); digitalWrite(15,HIGH);',
    SPI_BEGIN,
    // CH2 = 1.65 V on VREF = 3.3 V (attrs, wired rail also 3V3) -> 512 exact.
    'int a=rd3008(); int b=rd3008(); Serial.print("MCP3008_1:"); Serial.println(a); Serial.print("MCP3008:"); Serial.println(b);',
    'Serial.println("MCP_DONE"); }',
    'void loop(){delay(1000);}',
  ].join('\n'),
};

const SLAVES = [
  {
    key: 'mfrc522', type: 'openhw-mfrc522', done: 'MFRC_DONE',
    attrs: {},
    wires: (b) => [
      { from: `${b}:14`, to: 'slv1:MOSI' }, { from: `${b}:12`, to: 'slv1:SCK' }, { from: `${b}:13`, to: 'slv1:MISO' },
      { from: `${b}:15`, to: 'slv1:SDA' }, { from: `${b}:16`, to: 'slv1:RST' },
      { from: `${b}:3V3`, to: 'slv1:3V3' }, { from: `${b}:GND.1`, to: 'slv1:GND' },
    ],
    check: (serial) => {
      expect(hexAfter(serial, 'MFRC_VER')).toBe(0x92);
      expect(hexAfter(serial, 'MFRC_TXMODE')).toBe(0xab);
    },
  },
  {
    key: 'nrf24l01', type: 'openhw-nrf24l01', done: 'NRF_DONE',
    attrs: {},
    wires: (b) => [
      { from: `${b}:14`, to: 'slv1:MOSI' }, { from: `${b}:12`, to: 'slv1:SCK' }, { from: `${b}:13`, to: 'slv1:MISO' },
      { from: `${b}:15`, to: 'slv1:CSN' }, { from: `${b}:16`, to: 'slv1:CE' },
      { from: `${b}:3V3`, to: 'slv1:VCC' }, { from: `${b}:GND.1`, to: 'slv1:GND' },
    ],
    check: (serial) => {
      expect(hexAfter(serial, 'NRF_STATUS')).toBe(0x0e);
      expect(hexAfter(serial, 'CFG1')).toBe(0x08);
      expect(hexAfter(serial, 'NRF_CFG2')).toBe(0x0e);
      expect(hexAfter(serial, 'NRF_RFCH')).toBe(0x28);
    },
  },
  {
    key: 'cc1101', type: 'openhw-cc1101', done: 'CC_DONE',
    attrs: {},
    wires: (b) => [
      { from: `${b}:14`, to: 'slv1:MOSI' }, { from: `${b}:12`, to: 'slv1:SCK' }, { from: `${b}:13`, to: 'slv1:MISO' },
      { from: `${b}:15`, to: 'slv1:CSN' },
      { from: `${b}:3V3`, to: 'slv1:VCC' }, { from: `${b}:GND.1`, to: 'slv1:GND' },
    ],
    check: (serial) => {
      expect(hexAfter(serial, 'CC_MARC_IDLE2')).toBe(0x01);
      expect(hexAfter(serial, 'CC_MARC_RX')).toBe(0x0d);
      expect(hexAfter(serial, 'CC_REG18')).toBe(0x5a);
      // CC_MARC (the IDLE-after-SIDLE read) must not be captured by the
      // _RX/_IDLE2 labels above; assert it exact too.
      expect(hexAfter(serial, 'CC_MARC')).toBe(0x01);
    },
  },
  {
    key: 'mcp3008', type: 'openhw-mcp3008', done: 'MCP_DONE',
    attrs: { vref: '3.3', ch2: '1.65' },
    wires: (b) => [
      { from: `${b}:14`, to: 'slv1:DIN' }, { from: `${b}:12`, to: 'slv1:CLK' }, { from: `${b}:13`, to: 'slv1:DOUT' },
      { from: `${b}:15`, to: 'slv1:CS' },
      { from: `${b}:3V3`, to: 'slv1:VDD' }, { from: `${b}:3V3`, to: 'slv1:VREF' }, { from: `${b}:GND.1`, to: 'slv1:GND' },
    ],
    check: (serial, verdict) => {
      const first = decAfter(serial, 'MCP3008_1:');
      const second = decAfter(serial, 'MCP3008:');
      expect(first).toBe(512);
      expect(second).toBe(512);
      const st = stateOf(verdict, 'slv1');
      console.log('SLAVE_MCP_STATE', JSON.stringify(st));
      expect(Number(st.channel)).toBe(2);
      expect(Number(st.code)).toBe(512);
    },
  },
];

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
  page.on('pageerror', (e) => console.log('SLAVE_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/slavereg|Esp32ScRunner|esp32sim_boot|Error|abort/i.test(t)) console.log('SLAVE_CONSOLE:', t.slice(0, 350));
  });
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  await page.waitForTimeout(3000);
}

async function runCircuit(page, chip, slave) {
  // Scoped VmRSS watchdog: single process whose cmdline carries this
  // worktree's .tmp-vitest token (other lanes' trees excluded).
  const token = 'wt-fe-virt4/.tmp-vitest';
  let aborted = false;
  let maxSingle = 0;
  const watch = setInterval(async () => {
    try {
      let peak = 0;
      for (const n of readdirSync('/proc')) {
        if (!/^\d+$/.test(n)) continue;
        try {
          const cmd = readFileSync(`/proc/${n}/cmdline`, 'utf8');
          if (!cmd.includes(token) || !cmd.includes('chromiumdev_profile')) continue;
          const mm = /VmRSS:\s*(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
          if (mm) peak = Math.max(peak, Number(mm[1]) * 1024);
        } catch { /* raced exit */ }
      }
      if (peak > maxSingle) maxSingle = peak;
      if (peak > 1073741824) console.log(`SLAVE_RSS_WARN chip=${chip.key} slave=${slave.key} singleMB=${(peak / 1048576).toFixed(0)}`);
      if (peak > 2147483648) {
        aborted = true;
        console.log(`SLAVE_RSS_HARD chip=${chip.key} slave=${slave.key} singleMB=${(peak / 1048576).toFixed(0)}`);
        await page.close().catch(() => {});
      }
    } catch { /* page closing */ }
  }, 2000);
  try {
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [
        { id: 'board1', type: chip.type, attrs: {}, x: 100, y: 100 },
        { id: 'slv1', type: slave.type, attrs: slave.attrs, x: 430, y: 150 },
      ],
      wires: slave.wires('board1'),
      code: SLAVE_CODE[slave.key],
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate((done) => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: done, telemetryMode: 'detail', selectTelemetry: ['slv1'],
    }), slave.done);
    console.log('SLAVE_VERDICT', chip.key, slave.key, JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-600),
      state: stateOf(verdict, 'slv1'),
    }).slice(0, 1600));
    expect(verdict.ok).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    expect(verdict.pass).toBe(true);
    slave.check(String(verdict.serial || ''), verdict);
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('SLAVE_FQBN', chip.key, slave.key, JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
    expect(probe?.fqbn).toBe(chip.fqbn);
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* ignore */ }
    await page.waitForTimeout(700);
    if (aborted) throw new Error(`SLAVE_RSS_HARD ${chip.key}/${slave.key} single-process VmRSS exceeded`);
    console.log('SLAVE_RSS_PEAK', chip.key, slave.key, `singleMB=${(maxSingle / 1048576).toFixed(0)}`);
    return verdict;
  } finally {
    clearInterval(watch);
  }
}

test.describe('esp32 SPI slaves MFRC522/NRF24/CC1101/MCP3008 (S3/C3/C6 + classic control)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of CASES) {
    for (const slave of SLAVES) {
      if (onlySlaves.length && !onlySlaves.includes(slave.key)) continue;
      test(`${chip.type} SPI slave ${slave.key} synchronous register readback`, async ({ page }) => {
        await runCircuit(page, chip, slave);
      });
    }
  }
});

// ESP32-C5: board registered (openhw-esp32c5, esp32sim-chips C5 cell), but
// the pinned engine's C5 mask ROM stops at USB_BOOT ("wait usb download")
// — compiled sketches never execute, so no SPI slave cell can run yet.
// Named skip, never weakened; un-skip when the engine models C5 boot mode.
test.describe('esp32 SPI slaves (C5/S31 gaps)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test.skip('openhw-esp32c5 SPI slaves (BLOCKED: engine C5 boot-mode gap, ROM stops at USB_BOOT)', async ({ page }) => {
    const chip = { key: 'c5', type: 'openhw-esp32c5', fqbn: 'esp32:esp32:esp32c5' };
    await runCircuit(page, chip, SLAVES[0]);
  });

  test.skip('openhw-esp32s31 SPI slaves (BLOCKED: no committed SPI-master FIXEDBIN firmware; no arduino-esp32 S31 board)', async ({ page }) => {
    // public/firmware carries only esp32s31 hello/gpio/i2c flash images;
    // there is no SPI-master guest firmware to boot via FIXEDBIN, and no
    // backend-compilable esp32s31 Arduino board. Un-skip when an S31
    // SPI-master FIXEDBIN image is committed (and re-check the S31
    // master path: esp32s31 delivers via board.spi_transfer, not the
    // pins path the sync slave dispatch lives on).
    const chip = { key: 's31', type: 'openhw-esp32s31', fqbn: '' };
    await runCircuit(page, chip, SLAVES[0]);
  });
});
