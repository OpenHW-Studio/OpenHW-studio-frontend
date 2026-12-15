import { test, expect } from '@playwright/test';

// Virtual-component cells for the ⏳ Bridge SPI slaves row (all chips,
// FEATURES.md): MFRC522 / NRF24L01 / CC1101 register reads + MCP3008 SAR
// conversion, answered synchronously in-engine (bridge_spi_slave_set,
// runner kinds mfrc522=1 nrf24l01=2 cc1101=3 mcp3008=4). Sketches are the
// green classic catalog-sweep spi-c / iso-mcp3008 recipes re-pinned per
// chip; verdicts are the measured guest readbacks (VersionReg 0x92,
// NRF CONFIG 0x08, CC1101 MARCSTATE != 0xFF, MCP3008 code ~620 for
// CH2=2.0V/VREF=3.3V) plus host model state where the sweep asserts it.
//
// Env: VIRT_ONLY=rf|mcp3008  VIRT_CHIP=s3|c3|c6|cam|sc

const ONLY = process.env.VIRT_ONLY || '';
const CHIP_ONLY = process.env.VIRT_CHIP || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

// SPI bus pins (sck, miso, mosi) + CS/CE/RST pins per chip shell.
const CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', sck: 12, miso: 13, mosi: 14, rfCs: 16, rfRst: 4, nrfCs: 17, nrfCe: 18, ccCs: 5 },
  // C3 rfRst was GPIO20: measured hang on pin f09555bf — guest stalls
  // inside pinMode(20,OUTPUT) (USB D- pad; stepwise diag printed P21
  // then never P20, all other chips + MCP3008-C3 pass). Re-pinned to
  // GPIO2 (free digital pad on the C3 shell); ccCs stays GPIO21
  // (pinMode(21) proven completing in the same diag).
  { key: 'c3', type: 'openhw-esp32c3', sck: 4, miso: 5, mosi: 6, rfCs: 7, rfRst: 2, nrfCs: 10, nrfCe: 11, ccCs: 21 },
  { key: 'c6', type: 'openhw-esp32c6', sck: 6, miso: 7, mosi: 8, rfCs: 10, rfRst: 11, nrfCs: 12, nrfCe: 13, ccCs: 14 },
  // CAM breakout is only 12/13/14/15/16/2: CE shares the RST net (both
  // driven LOW, harmless for register reads); MISO=2.
  { key: 'cam', type: 'openhw-esp32-cam', sck: 14, miso: 2, mosi: 13, rfCs: 15, rfRst: 16, nrfCs: 12, nrfCe: 16, ccCs: 16 },
  { key: 'sc', type: 'openhw-esp32sc', sck: 18, miso: 19, mosi: 23, rfCs: 5, rfRst: 4, nrfCs: 16, nrfCe: 17, ccCs: 21 },
];

const rfCode = (c) => [
  '#include <SPI.h>',
  `void setup(){ Serial.begin(115200); Serial.println("SPIC_RDY");`,
  ` pinMode(${c.rfCs},OUTPUT); pinMode(${c.nrfCs},OUTPUT); pinMode(${c.ccCs},OUTPUT); pinMode(${c.rfRst},OUTPUT); pinMode(${c.nrfCe},OUTPUT);`,
  ` digitalWrite(${c.rfCs},HIGH); digitalWrite(${c.nrfCs},HIGH); digitalWrite(${c.ccCs},HIGH); digitalWrite(${c.rfRst},LOW);`,
  ` SPI.begin(${c.sck},${c.miso},${c.mosi},${c.rfCs}); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(100);`,
  ` digitalWrite(${c.rfCs},LOW); delay(60); SPI.transfer(0xEE); uint8_t ver=SPI.transfer(0xFF); digitalWrite(${c.rfCs},HIGH); delay(80);`,
  ' Serial.print("MFRC_VER1:"); Serial.println(ver,HEX);',
  ` digitalWrite(${c.rfCs},LOW); delay(60); SPI.transfer(0xEE); ver=SPI.transfer(0xFF); digitalWrite(${c.rfCs},HIGH); delay(80);`,
  ' Serial.print("MFRC_VER:"); Serial.println(ver,HEX);',
  ` digitalWrite(${c.nrfCs},LOW); delay(60); uint8_t stt=SPI.transfer(0x00); uint8_t cfg=SPI.transfer(0xFF); digitalWrite(${c.nrfCs},HIGH); delay(80);`,
  ' Serial.print("NRF_STATUS:"); Serial.print(stt,HEX); Serial.print(" CFG:"); Serial.println(cfg,HEX);',
  ` digitalWrite(${c.nrfCs},LOW); delay(60); SPI.transfer(0x00); cfg=SPI.transfer(0xFF); digitalWrite(${c.nrfCs},HIGH); delay(80);`,
  ' Serial.print("NRF_CFG2:"); Serial.println(cfg,HEX);',
  ` digitalWrite(${c.ccCs},LOW); delay(60); SPI.transfer(0x36); digitalWrite(${c.ccCs},HIGH); delay(80);`,
  ` digitalWrite(${c.ccCs},LOW); delay(60); SPI.transfer(0xB5); uint8_t marc=SPI.transfer(0xFF); digitalWrite(${c.ccCs},HIGH); delay(80);`,
  ' Serial.print("CC_MARC1:"); Serial.println(marc,HEX);',
  ` digitalWrite(${c.ccCs},LOW); delay(60); SPI.transfer(0xB5); marc=SPI.transfer(0xFF); digitalWrite(${c.ccCs},HIGH); delay(80);`,
  ' Serial.print("CC_MARC:"); Serial.println(marc,HEX);',
  ' Serial.println("SPIC_DONE"); }',
  'void loop(){ Serial.println("SPIC_TICK"); delay(1000); }',
].join('\n');

const mcpCode = (c) => [
  '#include <SPI.h>',
  `int rd3008(){ digitalWrite(${c.rfCs},LOW); delay(60); SPI.transfer(0x28); uint8_t b2=SPI.transfer(0xFF); uint8_t b3=SPI.transfer(0xFF); delay(30); digitalWrite(${c.rfCs},HIGH); delay(80); return (b2<<2)|(b3>>6); }`,
  `void setup(){ Serial.begin(115200); Serial.println("ISOMCP3_RDY"); pinMode(${c.rfCs},OUTPUT); digitalWrite(${c.rfCs},HIGH);`,
  ` SPI.begin(${c.sck},${c.miso},${c.mosi},${c.rfCs}); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(60);`,
  ' int a=rd3008(); int b=rd3008(); Serial.print("MCP3008_1:"); Serial.println(a); Serial.print("MCP3008:"); Serial.println(b); Serial.println("ISOMCP3_DONE"); }',
  'void loop(){ Serial.println("ISOMCP3_TICK"); delay(1000); }',
].join('\n');

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

const customOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || {};
};

test.describe('virt bridge SPI slaves MFRC522/NRF24/CC1101 (S3/C3/C6/CAM/SC)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of pick(CHIPS)) {
    test(`bridge SPI register reads on ${c.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'rf', 'VIRT_ONLY filter');
      const cfg = {
        components: [
          { id: 'board', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'rf1', type: 'openhw-mfrc522', attrs: {}, x: 420, y: 80 },
          { id: 'nrf1', type: 'openhw-nrf24l01', attrs: {}, x: 420, y: 180 },
          { id: 'cc1', type: 'openhw-cc1101', attrs: {}, x: 420, y: 280 },
        ],
        wires: [
          { from: `board:${c.mosi}`, to: 'rf1:MOSI' }, { from: `board:${c.sck}`, to: 'rf1:SCK' }, { from: `board:${c.miso}`, to: 'rf1:MISO' }, { from: `board:${c.rfCs}`, to: 'rf1:SDA' }, { from: `board:${c.rfRst}`, to: 'rf1:RST' }, { from: 'board:3V3', to: 'rf1:3V3' }, { from: 'board:GND', to: 'rf1:GND' },
          { from: `board:${c.mosi}`, to: 'nrf1:MOSI' }, { from: `board:${c.sck}`, to: 'nrf1:SCK' }, { from: `board:${c.miso}`, to: 'nrf1:MISO' }, { from: `board:${c.nrfCs}`, to: 'nrf1:CSN' }, { from: `board:${c.nrfCe}`, to: 'nrf1:CE' }, { from: 'board:3V3', to: 'nrf1:VCC' }, { from: 'board:GND', to: 'nrf1:GND' },
          { from: `board:${c.mosi}`, to: 'cc1:MOSI' }, { from: `board:${c.sck}`, to: 'cc1:SCK' }, { from: `board:${c.miso}`, to: 'cc1:MISO' }, { from: `board:${c.ccCs}`, to: 'cc1:CSN' }, { from: 'board:3V3', to: 'cc1:VCC' }, { from: 'board:GND', to: 'cc1:GND' },
        ],
        code: rfCode(c),
      };
      const setup = await page.evaluate((cc) => window.OpenHWE2E.setupCircuit(cc), cfg);
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 45000, selectTelemetry: ['rf1', 'nrf1', 'cc1'], serialNeedle: 'SPIC_DONE', telemetryMode: 'detail',
      }));
      console.log('VIRT_SPI_RF', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 700),
        rf: stateOf(verdict, 'rf1'), nrf: stateOf(verdict, 'nrf1'), cc: stateOf(verdict, 'cc1'),
      }).slice(0, 1600));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('MFRC_VER:92');
      expect(verdict.serial || '').toContain('NRF_CFG2:8');
      const marc = (verdict.serial || '').match(/CC_MARC:([0-9A-Fa-f]+)/)?.[1];
      expect(marc).toBeTruthy();
      expect(marc.toUpperCase()).not.toBe('FF');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});

test.describe('virt bridge SPI MCP3008 SAR (S3/C3/C6/CAM/SC)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of pick(CHIPS)) {
    test(`MCP3008 CH2 2.0V conversion on ${c.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'mcp3008', 'VIRT_ONLY filter');
      const cfg = {
        components: [
          { id: 'board', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'mcp3', type: 'openhw-mcp3008', attrs: { vref: '3.3', ch0: '0.0', ch1: '1.0', ch2: '2.0', ch3: '3.0', ch4: '4.0', ch5: '1.5', ch6: '2.5', ch7: '3.5' }, x: 420, y: 120 },
        ],
        wires: [
          { from: `board:${c.mosi}`, to: 'mcp3:DIN' }, { from: `board:${c.sck}`, to: 'mcp3:CLK' }, { from: `board:${c.miso}`, to: 'mcp3:DOUT' }, { from: `board:${c.rfCs}`, to: 'mcp3:CS' },
          { from: 'board:3V3', to: 'mcp3:VDD' }, { from: 'board:3V3', to: 'mcp3:VREF' }, { from: 'board:GND', to: 'mcp3:GND' },
        ],
        code: mcpCode(c),
      };
      const setup = await page.evaluate((cc) => window.OpenHWE2E.setupCircuit(cc), cfg);
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 35000, selectTelemetry: ['mcp3'], serialNeedle: 'ISOMCP3_DONE', telemetryMode: 'detail',
      }));
      const st = stateOf(verdict, 'mcp3');
      console.log('VIRT_SPI_MCP', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 500), state: st, custom: customOf(verdict, 'mcp3'),
      }).slice(0, 1200));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      // Host-model truth (sweep iso-mcp3008 verdict): model selected CH2 and
      // converted 2.0V/VREF 3.3V -> ~620. Guest MISO bytes are asserted too
      // when the sync slave replies reach the guest (spi-b recipe).
      expect(Number(st.channel)).toBe(2);
      expect(Number(st.code)).toBeGreaterThan(400);
      expect(Number(st.code)).toBeLessThan(800);
      const code = Number((verdict.serial || '').match(/MCP3008:(\d+)/)?.[1]);
      console.log('VIRT_SPI_MCP guestCode', c.key, code);
      expect(code).toBeGreaterThan(400);
      expect(code).toBeLessThan(800);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
