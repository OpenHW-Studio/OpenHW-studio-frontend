import { test, expect } from '@playwright/test';

// Sweep D3 — storage / bridge / ETM remainders on FE md pin
// 2c2f2aa23a1a3acc5f4c20b41dfb5c144bb058dd61c19f96b90f8b4fb6436f1b
// (repin-5, ef871885 cherry-picked as b0da592a; bridges x3 verified
// 8298585 B sha256 2c2f2aa2... on 2026-12-15; vite :5213 serves the
// same bytes). Lane started on md cbdf284a (pin 9a705e38) before the
// mid-lane pin switch; every cell below ran on 2c2f2aa2.
// Coordination: agent/sweep-b2 (pin 3a8cd6c2) owns PCNT/MCPWM/TWAI/I2C/
// ADC/UART/I2S and already ran exact MCP3008 C5/H2 there; the SPI-slave
// cells below are the assigned D3 re-proof on pin 9a705e38 plus the
// MFRC522 rows B2 did not run. No B2 queue is duplicated beyond that.
// Filters: D3_ONLY=sdspi|sdmmc|spislave|etm|lcd|s31  D3_CHIP=sc|h2|p4|c5|s31

const ONLY = (process.env.D3_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const CHIP_ONLY = process.env.D3_CHIP || '';
const groupOn = (g) => !ONLY.length || ONLY.includes(g);
const chipOn = (...keys) => !CHIP_ONLY || keys.includes(CHIP_ONLY);

// ---- shared page setup (C5 ETM / B2 proven shape) ----
async function setupPage(page, tag) {
  page.on('pageerror', (e) => console.log(`${tag}_PAGEERROR:`, String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|slavereg|sdmmc|Error|error|abort|Aborted/i.test(t)) {
      console.log(`${tag}_CONSOLE:`, t.slice(0, 350));
    }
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

async function runOnce(page, cfg, opts) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), cfg);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), opts);
  console.log('D3_VERDICT', JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-700),
  }).slice(0, 1800));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  return verdict;
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

function hexAfter(serial, label) {
  const m = new RegExp(`${label}[:=]([0-9A-Fa-f]+)`).exec(String(serial || ''));
  return m ? parseInt(m[1], 16) : NaN;
}
const customOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
const stateOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.state || t?.details?.metrics?.state || {};
};
const isLit = (c) => Boolean(c.glow)
  || Number(c.brightness ?? 0) > 0
  || parseFloat(String(c.current ?? '0')) > 0
  || /^(dim|on|bright|lit)$/i.test(String(c.status || ''));

// =====================================================================
// Cell 1 — SD-over-SPI: SC (classic silicon), H2, P4.
// Raw CMD24/CMD17 recipe from esp32sim-sdspi-chips.spec.js (S3/C3/C6/C5
// PASS), pins per arduino-esp32 3.3.10 variants/<chip>/pins_arduino.h:
//   classic/SC: chips recipe remap SCK/MISO/MOSI/CS = 12/13/14/15
//   h2:  SCK=10 MISO=11 MOSI=25 SS=0   (variants/esp32h2/pins_arduino.h)
//   p4:  SCK=36 MISO=33 MOSI=32 SS=26  (variants/esp32p4/pins_arduino.h)
// CS is driven manually in all three (the recipe bit-bangs CS; the
// engine's synchronous SD SPI slave kind 5 answers guest transfers).
// Exact asserts unchanged: TOK:FE + SD_BAD:0.
// =====================================================================
function sdSpiCode(sck, miso, mosi, cs) {
  return '#include <SPI.h>\n'
    + 'uint8_t X(uint8_t b){return SPI.transfer(b);}\n'
    + 'uint8_t cmd(uint8_t i,uint32_t a,uint8_t c){X(0x40|i);X(a>>24);X(a>>16);X(a>>8);X(a);uint8_t r=X(c);for(int k=0;k<64&&r==0xFF;k++)r=X(0xFF);return r;}\n'
    + `void setup(){Serial.begin(115200);Serial.println("SD_READY");pinMode(${cs},OUTPUT);digitalWrite(${cs},HIGH);SPI.begin(${sck},${miso},${mosi},${cs});SPI.beginTransaction(SPISettings(250000,MSBFIRST,SPI_MODE0));digitalWrite(${cs},HIGH);for(int i=0;i<10;i++)X(0xFF);digitalWrite(${cs},LOW);X(0xFF);delay(5);\n`
    + 'uint8_t r=0xFF;for(int t=0;t<10&&r==0xFF;t++){r=cmd(0,0,0x95);if(r==0xFF){digitalWrite(' + cs + ',HIGH);X(0xFF);digitalWrite(' + cs + ',LOW);X(0xFF);}}Serial.print("R0:");Serial.println(r,HEX);\n'
    + 'r=cmd(8,0x1AA,0x87);Serial.print("R8:");Serial.println(r,HEX);for(int i=0;i<4;i++){Serial.print(X(0xFF),HEX);Serial.print(" ");}Serial.println("");\n'
    + 'for(int t=0;t<100;t++){cmd(55,0,0xFF);r=cmd(41,0x40000000,0xFF);if(r==0)break;}Serial.print("R41:");Serial.println(r,HEX);\n'
    + `r=cmd(58,0,0xFF);Serial.print("R58:");Serial.println(r,HEX);for(int i=0;i<4;i++)X(0xFF);digitalWrite(${cs},HIGH);X(0xFF);Serial.println("SD_INIT");\n`
    + `digitalWrite(${cs},LOW);r=cmd(24,1,0xFF);Serial.print("R24:");Serial.println(r,HEX);X(0xFF);X(0xFE);for(int i=0;i<512;i++)X(i&0xFF);X(0xFF);X(0xFF);uint8_t dr=0xFF;for(int k=0;k<64&&dr==0xFF;k++)dr=X(0xFF);Serial.print("DR:");Serial.println(dr,HEX);while(X(0xFF)==0)X(0xFF);digitalWrite(${cs},HIGH);X(0xFF);Serial.println("SD_WROTE");\n`
    + `digitalWrite(${cs},LOW);r=cmd(17,1,0xFF);Serial.print("R17:");Serial.println(r,HEX);uint8_t tok=0xFF;for(int k=0;k<1000&&tok==0xFF;k++)tok=X(0xFF);Serial.print("TOK:");Serial.println(tok,HEX);int bad=0;if(tok==0xFE){for(int i=0;i<512;i++){uint8_t b=X(0xFF);if(b!=(i&0xFF))bad++;}X(0xFF);X(0xFF);}else bad=9999;digitalWrite(${cs},HIGH);X(0xFF);Serial.print("SD_BAD:");Serial.println(bad);Serial.println("SD_DONE");}\n`
    + 'void loop(){delay(1000);}\n';
}

const SD_SPI_CELLS = [
  // SC wires use the plain numeric pin ids of the openhw-esp32sc
  // component (component-registry pin list carries '12','13','14','15').
  {
    key: 'sc', type: 'openhw-esp32sc', fqbn: null,
    sck: 12, miso: 13, mosi: 14, cs: 15, pinFmt: (n) => `${n}`,
  },
  {
    key: 'h2', type: 'openhw-esp32h2', fqbn: 'esp32:esp32:esp32h2',
    sck: 10, miso: 11, mosi: 25, cs: 0, pinFmt: (n) => `GPIO${n}`,
  },
  {
    key: 'p4', type: 'openhw-esp32p4', fqbn: 'esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal',
    sck: 36, miso: 33, mosi: 32, cs: 26, pinFmt: (n) => `GPIO${n}`,
  },
];

for (const c of SD_SPI_CELLS) {
  test.describe(`D3 SD-over-SPI (${c.key})`, () => {
    test.setTimeout(360000);
    test.beforeEach(async ({ page }) => { await setupPage(page, 'D3SDSPI'); });

    test(`SD over SPI raw CMD24/CMD17 byte-exact on ${c.type}`, async ({ page }) => {
      test.skip(!groupOn('sdspi') || !chipOn(c.key), 'D3_ONLY/D3_CHIP filter');
      const P = c.pinFmt;
      const verdict = await runOnce(page, {
        components: [
          { id: 'esp1', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 120 },
        ],
        wires: [
          { from: `esp1:${P(c.mosi)}`, to: 'sd1:MOSI' },
          { from: `esp1:${P(c.miso)}`, to: 'sd1:MISO' },
          { from: `esp1:${P(c.sck)}`, to: 'sd1:SCK' },
          { from: `esp1:${P(c.cs)}`, to: 'sd1:CS' },
          { from: 'esp1:3V3', to: 'sd1:VCC' },
          { from: 'esp1:GND.1', to: 'sd1:GND' },
          { from: 'esp1:GND.2', to: 'sd1:CD' },
        ],
        code: sdSpiCode(c.sck, c.miso, c.mosi, c.cs),
      }, { forMs: 120000, selectTelemetry: ['sd1'], serialNeedle: 'SD_DONE', telemetryMode: 'detail' });
      const serial = String(verdict.serial || '');
      console.log(`D3_SDSPI_${c.key.toUpperCase()}`, serial.slice(0, 900));
      expect(serial).toContain('SD_INIT');
      expect(serial).toContain('TOK:FE');
      expect(serial).toContain('SD_BAD:0');
      expect(serial).toContain('SD_DONE');
      if (c.fqbn) {
        const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
        console.log('D3_SDSPI_FQBN', c.key, JSON.stringify({ fqbn: probe?.fqbn }));
        expect(probe?.fqbn).toBe(c.fqbn);
      }
      await stopPage(page);
    });
  });
}

// =====================================================================
// Cell 2 — SDMMC host on ESP32-P4 (slot 0).
// Arduino SD_MMC API exists for P4 slot0 in core 3.3.10
// (libraries/SD_MMC/src/SD_MMC.cpp:65,138,229 BOARD_SDMMC_SLOT==0 /
// CONFIG_IDF_TARGET_ESP32P4; variants/esp32p4 pins_arduino.h
// BOARD_SDMMC_SLOT 0, power pin 45) and compiles here:
// arduino-cli --fqbn esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal
// SD_MMC.setPins(43,44,39,40,41,42)+begin sketch -> 402344 B PASS
// (2026-12-15, this lane). The exact CMD8/ACMD41/OCR asserts mirror
// esp32sim-sdmmc-s3.spec.js, so the browser stimulus is the proven
// raw-register sequence at the P4 SDMMC base 0x50083000 (engine
// esp32p4/src/bus.rs native test writes CMD at 0x5008_302c with
// start bit31 and NO S3 bit16 — classic-style sendCmd). No GPIO-matrix
// clock routing: the card sits in the slot-0 IO_MUX socket
// (esp32p4 periph SdPins::SOCKET clk43/cmd44/d0-3 39-42, the variant
// SDMMC defaults) and the runner attaches load kind 8 for esp32p4
// with board sdcard:1 (esp32sc-runner.ts sdmmc gate). SD_MMC.begin()
// itself is left to the IDF driver path; this cell proves the host
// register/IDMAC/card path byte-exact (SDMMC_BAD:0).
// =====================================================================
const SDMMC_P4_CODE = [
  'static volatile uint32_t *const SDMM = (volatile uint32_t*)0x50083000u;',
  'enum { R_CTRL=0x00, R_CLKDIV=0x08, R_BLKSIZ=0x1c, R_BYTCNT=0x20, R_INTMASK=0x24, R_CMDARG=0x28, R_CMD=0x2c, R_RESP0=0x30, R_RINTSTS=0x44, R_BMOD=0x80, R_PLDMND=0x84, R_DBADDR=0x88, R_IDSTS=0x8c, R_IDINTEN=0x90 };',
  'static uint32_t rd(uint32_t off){ return SDMM[off>>2]; }',
  'static void wr(uint32_t off, uint32_t v){ SDMM[off>>2]=v; }',
  'static uint32_t sendCmd(uint32_t idx, uint32_t arg, uint32_t flags){',
  '  wr(R_RINTSTS, 0xFFFFFFFFu); wr(R_CMDARG, arg);',
  '  wr(R_CMD, (1u<<31) | flags | idx);',
  '  for(uint32_t t=0;t<2000000;t++){ if(rd(R_RINTSTS) & (1u<<2)) break; }',
  '  uint32_t r = rd(R_RINTSTS); wr(R_RINTSTS, r); return r;',
  '}',
  'static uint8_t *descBuf; static uint8_t *dataBuf; static uint8_t *dataBuf2;',
  'static void armIdmac(volatile uint8_t *buf){',
  '  volatile uint32_t *d = (volatile uint32_t*)descBuf;',
  '  d[0]=(1u<<31)|(1u<<4)|(1u<<2); d[1]=512; d[2]=(uint32_t)buf; d[3]=0;',
  '  wr(R_CTRL, (1u<<4)|(1u<<25)|(1u<<5));',
  '  wr(R_BMOD, (1u<<7)|(1u<<1));',
  '  wr(R_IDINTEN, 0x337u);',
  '  wr(R_INTMASK, 0xFFFFFFFFu);',
  '  wr(R_BYTCNT, 512); wr(R_BLKSIZ, 512);',
  '  wr(R_DBADDR, (uint32_t)descBuf);',
  '  wr(R_PLDMND, 1);',
  '}',
  'static uint32_t waitDataOver(){',
  '  for(uint32_t t=0;t<2000000;t++){',
  '    if(rd(R_RINTSTS) & (1u<<3)) return rd(R_RINTSTS);',
  '    if(rd(R_IDSTS) & 1u) return rd(R_RINTSTS);',
  '  }',
  '  return rd(R_RINTSTS);',
  '}',
  'void setup(){',
  '  Serial.begin(115200);',
  '  Serial.println("SDMMC_READY");',
  '  descBuf = (uint8_t*)malloc(64); dataBuf = (uint8_t*)malloc(512); dataBuf2 = (uint8_t*)malloc(512);',
  '  wr(R_CTRL, 7u | (1u<<4));',
  '  Serial.print("SDMMC_CTRL="); Serial.println(rd(R_CTRL), HEX);',
  '  Serial.print("SDMMC_BLKSIZ="); Serial.println(rd(R_BLKSIZ), HEX);',
  '  uint32_t r = sendCmd(0, 0, 0);',
  '  Serial.print("SDMMC_CMD0="); Serial.println(r, HEX);',
  '  r = sendCmd(8, 0x1aa, (1u<<6));',
  '  Serial.print("SDMMC_CMD8="); Serial.println(r, HEX);',
  '  Serial.print("SDMMC_RESP0="); Serial.println(rd(R_RESP0), HEX);',
  '  uint32_t ocr = 0;',
  '  for(int t=0;t<100;t++){ sendCmd(55, 0, (1u<<6)); sendCmd(41, 0x40ff8000u, (1u<<6)); ocr = rd(R_RESP0); if(ocr & (1u<<31)) break; }',
  '  Serial.print("SDMMC_OCR="); Serial.println(ocr, HEX);',
  '  sendCmd(2, 0, (1u<<6)|(1u<<7));',
  '  sendCmd(3, 0, (1u<<6));',
  '  uint32_t rca = rd(R_RESP0) >> 16;',
  '  Serial.print("SDMMC_RCA="); Serial.println(rca, HEX);',
  '  sendCmd(7, rca << 16, (1u<<6));',
  '  for(int i=0;i<512;i++) dataBuf[i] = (uint8_t)(i*7 ^ (i>>2));',
  '  armIdmac(dataBuf);',
  '  r = sendCmd(24, 5, (1u<<6)|(1u<<9)|(1u<<10));',
  '  uint32_t dw = waitDataOver();',
  '  Serial.print("SDMMC_CMD24="); Serial.println(r, HEX);',
  '  Serial.print("SDMMC_WOVER="); Serial.println(dw, HEX);',
  '  memset(dataBuf2, 0, 512);',
  '  armIdmac(dataBuf2);',
  '  r = sendCmd(17, 5, (1u<<6)|(1u<<9));',
  '  uint32_t dr = waitDataOver();',
  '  Serial.print("SDMMC_CMD17="); Serial.println(r, HEX);',
  '  Serial.print("SDMMC_ROVER="); Serial.println(dr, HEX);',
  '  int bad = 0; for(int i=0;i<512;i++){ if(dataBuf2[i] != dataBuf[i]) bad++; }',
  '  Serial.print("SDMMC_BAD:"); Serial.println(bad);',
  '  Serial.println("SDMMC_DONE");',
  '}',
  'void loop(){ delay(1000); }',
].join('\n') + '\n';

test.describe('D3 SDMMC host P4 (raw registers + engine SdCard slot0)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'D3SDMMC'); });

  test('P4 init handshake + IDMAC block write/readback byte-exact', async ({ page }) => {
    test.skip(!groupOn('sdmmc') || !chipOn('p4'), 'D3_ONLY/D3_CHIP filter');
    const verdict = await runOnce(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32p4', attrs: { sdcard: '1' }, x: 100, y: 100 },
      ],
      wires: [],
      code: SDMMC_P4_CODE,
    }, { forMs: 120000, selectTelemetry: [], serialNeedle: 'SDMMC_DONE', telemetryMode: 'detail' });
    const serial = String(verdict.serial || '');
    console.log('D3_SDMMC_P4', serial.slice(0, 1200));
    expect(serial).toContain('SDMMC_CMD8=4');
    expect(serial).toContain('SDMMC_RESP0=1AA');
    expect(hexAfter(serial, 'SDMMC_CMD0') & 4).toBe(4);
    expect(hexAfter(serial, 'SDMMC_OCR') & 0x80000000).toBeTruthy();
    expect(serial).toContain('SDMMC_BAD:0');
    expect(serial).toContain('SDMMC_DONE');
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('D3_SDMMC_FQBN', JSON.stringify({ fqbn: probe?.fqbn }));
    expect(probe?.fqbn).toBe('esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal');
    await stopPage(page);
  });
});

// =====================================================================
// Cell 3 — Bridge SPI slaves exact on C5 + H2 (pin 2c2f2aa2 re-proof;
// B2 ran MCP3008 exact on pin 3a8cd6c2, MFRC522 is new here).
// Mirror esp32-spi-slaves-chips.spec.js (sole-candidate CS dispatch,
// runner wireBusBridges registers kinds mfrc522=1 / mcp3008=4 on both
// GP-SPI hosts). Pins per variant: C5 SCK10/MISO9/MOSI8/SS6 (B2-proven),
// H2 SCK10/MISO11/MOSI25/SS0. RST (MFRC522) on GPIO16 both chips.
// =====================================================================
function mcp3008Code(c) {
  return [
    '#include <SPI.h>',
    `int rd3008(){ digitalWrite(${c.ss},LOW); delay(60); SPI.transfer(0x28); uint8_t b2=SPI.transfer(0xFF); uint8_t b3=SPI.transfer(0xFF); delay(30); digitalWrite(${c.ss},HIGH); delay(80); return (b2<<2)|(b3>>6); }`,
    `void setup(){ Serial.begin(115200); Serial.println("MCP_RDY"); pinMode(${c.ss},OUTPUT); digitalWrite(${c.ss},HIGH);`,
    ` SPI.begin(${c.sck},${c.miso},${c.mosi},${c.ss}); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(100);`,
    ' int a=rd3008(); int b=rd3008(); Serial.print("MCP3008_1:"); Serial.println(a); Serial.print("MCP3008:"); Serial.println(b);',
    ' Serial.println("MCP_DONE"); }',
    'void loop(){delay(1000);}',
  ].join('\n');
}

function mfrc522Code(c) {
  const begin = `SPI.begin(${c.sck},${c.miso},${c.mosi},${c.ss}); SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0)); delay(100);`;
  return [
    '#include <SPI.h>',
    `void setup(){ Serial.begin(115200); pinMode(${c.ss},OUTPUT); digitalWrite(${c.ss},HIGH); pinMode(${c.rst},OUTPUT); digitalWrite(${c.rst},HIGH);`,
    ` ${begin}`,
    ` digitalWrite(${c.ss},LOW); delay(60); SPI.transfer(0xEE); uint8_t ver=SPI.transfer(0xFF); digitalWrite(${c.ss},HIGH); delay(80);`,
    ' Serial.print("MFRC_VER:"); Serial.println(ver,HEX);',
    ` digitalWrite(${c.ss},LOW); delay(60); SPI.transfer(0x24); SPI.transfer(0xAB); digitalWrite(${c.ss},HIGH); delay(80);`,
    ` digitalWrite(${c.ss},LOW); delay(60); SPI.transfer(0xA4); uint8_t txm=SPI.transfer(0xFF); digitalWrite(${c.ss},HIGH); delay(80);`,
    ' Serial.print("MFRC_TXMODE:"); Serial.println(txm,HEX);',
    ' Serial.println("MFRC_DONE"); }',
    'void loop(){delay(1000);}',
  ].join('\n');
}

const SPI_SLAVE_CHIPS = [
  { key: 'c5', type: 'openhw-esp32c5', fqbn: 'esp32:esp32:esp32c5', sck: 10, miso: 9, mosi: 8, ss: 6, rst: 16 },
  { key: 'h2', type: 'openhw-esp32h2', fqbn: 'esp32:esp32:esp32h2', sck: 10, miso: 11, mosi: 25, ss: 0, rst: 16 },
];

for (const c of SPI_SLAVE_CHIPS) {
  test.describe(`D3 bridge SPI slaves (${c.key})`, () => {
    test.setTimeout(360000);
    test.beforeEach(async ({ page }) => { await setupPage(page, 'D3SLAVE'); });

    test(`MCP3008 exact 512 on ${c.type} (pin 2c2f2aa2)`, async ({ page }) => {
      test.skip(!groupOn('spislave') || !chipOn(c.key), 'D3_ONLY/D3_CHIP filter');
      const verdict = await runOnce(page, {
        components: [
          { id: 'board1', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'slv1', type: 'openhw-mcp3008', attrs: { vref: '3.3', ch2: '1.65' }, x: 430, y: 150 },
        ],
        wires: [
          { from: `board1:GPIO${c.mosi}`, to: 'slv1:DIN' },
          { from: `board1:GPIO${c.sck}`, to: 'slv1:CLK' },
          { from: `board1:GPIO${c.miso}`, to: 'slv1:DOUT' },
          { from: `board1:GPIO${c.ss}`, to: 'slv1:CS' },
          { from: 'board1:3V3', to: 'slv1:VDD' },
          { from: 'board1:3V3', to: 'slv1:VREF' },
          { from: 'board1:GND.1', to: 'slv1:GND' },
        ],
        code: mcp3008Code(c),
      }, { forMs: 120000, selectTelemetry: ['slv1'], serialNeedle: 'MCP_DONE', telemetryMode: 'detail' });
      const serial = String(verdict.serial || '');
      console.log('D3_MCP', c.key, serial.slice(-400), 'state', JSON.stringify(stateOf(verdict, 'slv1')));
      expect(Number(/MCP3008_1:(\d+)/.exec(serial)?.[1])).toBe(512);
      expect(Number(/MCP3008:(\d+)/.exec(serial)?.[1])).toBe(512);
      const st = stateOf(verdict, 'slv1');
      expect(Number(st.channel)).toBe(2);
      expect(Number(st.code)).toBe(512);
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log('D3_MCP_FQBN', c.key, JSON.stringify({ fqbn: probe?.fqbn }));
      expect(probe?.fqbn).toBe(c.fqbn);
      await stopPage(page);
    });

    test(`MFRC522 exact registers on ${c.type}`, async ({ page }) => {
      test.skip(!groupOn('spislave') || !chipOn(c.key), 'D3_ONLY/D3_CHIP filter');
      const verdict = await runOnce(page, {
        components: [
          { id: 'board1', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'slv1', type: 'openhw-mfrc522', attrs: {}, x: 430, y: 150 },
        ],
        wires: [
          { from: `board1:GPIO${c.mosi}`, to: 'slv1:MOSI' },
          { from: `board1:GPIO${c.sck}`, to: 'slv1:SCK' },
          { from: `board1:GPIO${c.miso}`, to: 'slv1:MISO' },
          { from: `board1:GPIO${c.ss}`, to: 'slv1:SDA' },
          { from: `board1:GPIO${c.rst}`, to: 'slv1:RST' },
          { from: 'board1:3V3', to: 'slv1:3V3' },
          { from: 'board1:GND.1', to: 'slv1:GND' },
        ],
        code: mfrc522Code(c),
      }, { forMs: 120000, selectTelemetry: ['slv1'], serialNeedle: 'MFRC_DONE', telemetryMode: 'detail' });
      const serial = String(verdict.serial || '');
      console.log('D3_MFRC', c.key, serial.slice(-400));
      expect(hexAfter(serial, 'MFRC_VER')).toBe(0x92);
      expect(hexAfter(serial, 'MFRC_TXMODE')).toBe(0xab);
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log('D3_MFRC_FQBN', c.key, JSON.stringify({ fqbn: probe?.fqbn }));
      expect(probe?.fqbn).toBe(c.fqbn);
      await stopPage(page);
    });
  });
}

// =====================================================================
// Cell 4 — ETM timer -> GPIO task, P4 + H2 browser cells.
// Port of esp32c5-etm.spec.js structure (TG0 alarm -> ETM ch0 -> GPIO
// SET task 1, wired-LED host truth; firmware never writes the pin
// after wiring — loop() only reads OUT and prints).
// P4 (engine esp32p4 etm_tests): ETM 0x500d5000, GPIO 0x500e0000,
// TIMG0 0x500c2000; dispatch event = 53+g*2+t (periph.rs etm_dispatch)
// = IDF TG0_EVT_CNT_CMP_TIMER0 53 (soc_etm_source.h:62, core 3.3.10
// p4-libs); GPIO set ch0 task = 1 (soc_etm_source.h:245); native
// test binds pin1 via GPIO+0xfa0 byte 8*(pin%4) + GPIO+0x24 W1TS
// (gpio_reg.h ENABLE_W1TS +0x24). Wired pin GPIO5 (B2-proven board
// pin) instead of the native pin1.
// H2 (engine esp32h2 etm_tests): ETM 0x60013000, GPIO 0x60091000,
// TIMG0 0x60009000 prescaler 32 -> 1 MHz; dispatch 48+g (periph.rs)
// = IDF TIMER0_EVT_CNT_CMP_TIMER0 48 (soc_etm_source.h:55, h2-libs);
// same +0xfa0 bind / +0x24 ENABLE_W1TS. Wired pin GPIO8 (chips-proven
// H2 wired-LED pin). Native tests use toggle task 17; this cell uses
// set task 1 so the host LED truth is steady-state, as on C5.
// =====================================================================
function etmCode({ timg, gpio, etm, evt, pin, prescaler }) {
  // GPIO_EXT_ETM_TASK_Pn_CFG is word-indexed by pin/4 (esp-periph
  // gpio.rs etm_gpio_task: cfg = etm_task_cfg[pin/4], byte (pin%4)*8);
  // the native tests' pin1 -> word0 byte1 (1<<8) is that special case.
  const bindWord = pin >> 2;
  const bind = 1 << (8 * (pin % 4));
  return [
    `volatile uint32_t *const TIMG0=(volatile uint32_t*)${timg};`,
    `volatile uint32_t *const GPIO=(volatile uint32_t*)${gpio};`,
    `volatile uint32_t *const ETM=(volatile uint32_t*)${etm};`,
    'void setup(){',
    '  Serial.begin(115200);',
    `  pinMode(${pin},OUTPUT);`,
    '  // TG0 T0 counting up, autoreload at 100 (engine alarm_timer).',
    `  TIMG0[0]=(1u<<31)|(1u<<30)|(1u<<29)|(1u<<10)|(${prescaler}u<<13);`,
    '  TIMG0[4]=100; TIMG0[6]=0; TIMG0[8]=0;',
    `  // GPIO ETM task bind: pin${pin} <- task ch0 enable byte (engine bind_gpio_task).`,
    `  GPIO[0xfa0/4+${bindWord}]=${bind}u;`,
    `  GPIO[0x24/4]=1u<<${pin}; // ENABLE_W1TS pin${pin} (+0x24, IDF gpio_reg.h both chips)`,
    `  Serial.print("ETM_PIN_PRE:"); Serial.println((GPIO[1]>>${pin})&1u);`,
    `  // ETM ch0: event ${evt} (TG0 T0 alarm) -> task 1 (GPIO set ch0), enabled.`,
    `  ETM[0x18/4]=${evt}; ETM[0x18/4+1]=1; ETM[0x04/4]=1u<<0;`,
    '  Serial.println("ETM_READY");',
    '}',
    `void loop(){Serial.print("ETM_PIN:");Serial.println((GPIO[1]>>${pin})&1u);delay(500);}`,
  ].join('\n');
}

const ETM_CELLS = [
  {
    key: 'p4', type: 'openhw-esp32p4', fqbn: 'esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal',
    pin: 5, code: etmCode({ timg: '0x500c2000u', gpio: '0x500e0000u', etm: '0x500d5000u', evt: 53, pin: 5, prescaler: 80 }),
  },
  {
    key: 'h2', type: 'openhw-esp32h2', fqbn: 'esp32:esp32:esp32h2',
    pin: 8, code: etmCode({ timg: '0x60009000u', gpio: '0x60091000u', etm: '0x60013000u', evt: 48, pin: 8, prescaler: 32 }),
  },
];

for (const c of ETM_CELLS) {
  test.describe(`D3 ETM timer->GPIO (${c.key})`, () => {
    test.setTimeout(360000);
    test.beforeEach(async ({ page }) => { await setupPage(page, 'D3ETM'); });

    test(`TG0 alarm event drives GPIO set task onto wired LED pin on ${c.type}`, async ({ page }) => {
      test.skip(!groupOn('etm') || !chipOn(c.key), 'D3_ONLY/D3_CHIP filter');
      const verdict = await runOnce(page, {
        components: [
          { id: 'board1', type: c.type, attrs: {}, x: 100, y: 100 },
          { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
        ],
        wires: [
          { from: `board1:GPIO${c.pin}`, to: 'led1:A' },
          { from: 'board1:GND.1', to: 'led1:K' },
        ],
        code: c.code,
      }, { forMs: 90000, serialNeedle: 'ETM_PIN:1', telemetryMode: 'detail', selectTelemetry: ['led1'] });
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      const all = `${String(snap?.serialText || '')}\n${String(verdict.serial || '')}`;
      console.log(`D3_ETM_${c.key.toUpperCase()}`, all.slice(0, 1000));
      expect(all).toContain('ETM_PIN_PRE:0');
      expect(all).toContain('ETM_READY');
      expect(all).toContain('ETM_PIN:1');
      const led = customOf(verdict, 'led1');
      console.log('D3_ETM_LED', c.key, JSON.stringify(led));
      expect(isLit(led)).toBe(true);
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log('D3_ETM_FQBN', c.key, JSON.stringify({ fqbn: probe?.fqbn }));
      expect(probe?.fqbn).toBe(c.fqbn);
      await stopPage(page);
    });
  });
}

// =====================================================================
// Cell 5 — LCD P4 probe/cell.
// Compile probe (2026-12-15, this lane): a minimal esp_lcd i80 sketch
// (esp_lcd_new_i80_bus + esp_lcd_new_panel_io_i80, esp_lcd_panel_io.h /
// esp_lcd_panel_ops.h) COMPILES for the P4 in arduino-esp32 3.3.10:
//   arduino-cli --fqbn esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal
//   -> Sketch uses 321908 bytes PASS (same core the backend compiles).
// So an esp_lcd C-API path exists at compile level. At runtime the
// P4 engine's device_set! (esp32p4/src/periph.rs) mounts NO LCD_CAM
// device (block 0x500dc exists only as an interrupt-dump name), so
// esp_lcd runtime register programming lands in unmodelled misc RAM
// and byte-burst delivery has no engine take-home ABI — the honest
// browser scope (mirror esp32sim-lcd-s3.spec.js): native raw-register
// init + exact readback print at DR_REG_LCDCAM_BASE 0x500dc000
// (p4-libs reg_base.h:109 HPPERIPH1+0x1C000; lcd_cam_reg.h offsets
// CLOCK 0x00, CAM_CTRL 0x04, CAM_CTRL1 0x08, LCD_USER 0x14,
// LCD_CTRL 0x1c, LCD_CTRL1 0x20, LCD_FIRST_CMD_VAL 0x28).
// Asserts are the exact words written (misc-RAM readback on P4, unlike
// S3's modelled self-clearing CAM_UPDATE bit).
// =====================================================================
const LCD_P4_CODE = [
  'static volatile uint32_t *const LCD = (volatile uint32_t*)0x500dc000u;',
  'static uint32_t rd(uint32_t off){ return LCD[off>>2]; }',
  'static void wr(uint32_t off, uint32_t v){ LCD[off>>2]=v; }',
  'void setup(){',
  '  Serial.begin(115200);',
  '  Serial.println("LCD_READY");',
  '  wr(0x28, 0x2Cu);',
  '  Serial.print("LCD_CMDVAL="); Serial.println(rd(0x28), HEX);',
  '  wr(0x14, (1u<<27)|(1u<<26)|(1u<<31));',
  '  Serial.print("LCD_USER="); Serial.println(rd(0x14), HEX);',
  '  wr(0x1c, (1u<<31) | (319u<<11) | (239u<<21));',
  '  Serial.print("LCD_CTRL="); Serial.println(rd(0x1c), HEX);',
  '  wr(0x20, (479u<<8) | (171u<<20));',
  '  Serial.print("LCD_CTRL1="); Serial.println(rd(0x20), HEX);',
  '  wr(0x00, 0x00020001u);',
  '  Serial.print("LCD_CLK="); Serial.println(rd(0x00), HEX);',
  '  wr(0x04, (1u<<29)|(1u<<4));',
  '  Serial.print("CAM_CTRL="); Serial.println(rd(0x04), HEX);',
  '  wr(0x08, (1u<<29));',
  '  Serial.print("CAM_CTRL1="); Serial.println(rd(0x08), HEX);',
  '  Serial.println("LCD_DONE");',
  '}',
  'void loop(){ delay(1000); }',
].join('\n') + '\n';

test.describe('D3 LCD P4 registers (native init + readback, esp_lcd compile-probed)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'D3LCD'); });

  test('guest MMIO readbacks match written init words at 0x500dc000', async ({ page }) => {
    test.skip(!groupOn('lcd') || !chipOn('p4'), 'D3_ONLY/D3_CHIP filter');
    const verdict = await runOnce(page, {
      components: [{ id: 'board1', type: 'openhw-esp32p4', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: LCD_P4_CODE,
    }, { forMs: 90000, selectTelemetry: [], serialNeedle: 'LCD_DONE', telemetryMode: 'detail' });
    const serial = String(verdict.serial || '');
    console.log('D3_LCD_P4', serial.slice(0, 1200));
    expect(serial).toContain('LCD_CMDVAL=2C');
    expect(serial).toContain('LCD_USER=8C000000');
    expect(serial).toContain('LCD_CTRL=9DE9F800');
    expect(serial).toContain('LCD_CTRL1=AB1DF00');
    expect(serial).toContain('LCD_CLK=20001');
    // Misc-RAM readback preserves the written words verbatim.
    expect(serial).toContain('CAM_CTRL=20000010');
    expect(serial).toContain('CAM_CTRL1=20000000');
    expect(serial).toContain('LCD_DONE');
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('D3_LCD_FQBN', JSON.stringify({ fqbn: probe?.fqbn }));
    expect(probe?.fqbn).toBe('esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal');
    await stopPage(page);
  });
});

// =====================================================================
// Cells 7-12 — ESP32-S31 FIXEDBIN stimulus fixtures #2 (engine commit
// a8535567; evidence docs/evidence/s31-fixtures2/README.md in the engine
// repo, verbatim native serials quoted per cell below). Assets copied to
// public/firmware/esp32s31-{touch,dac,ledc,timers,psram,cam}-fixture.bin
// with esp32s31-fixtures2-NOTICE.txt beside them (shas verified on copy).
// Shape mirrors esp32sim-s31-fixtures.spec.js (lane #1): board
// openhw-esp32s31, attrs.firmware = merged image, code placeholder,
// verdict serial + snapshot serial concatenated. Pin 2c2f2aa2.
//   LEDC    expect PASS (IDF driver, get_freq=5000 exact, DUTY_R 512<<4)
//   Timers  expect PASS esp_timer + TWDT bite (pin 34d06c9c: MWDT tick
//           pump landed in engine base 17a74327 — soc.rs tick path now
//           advances Mwdt::advance_xtal; guest bites its armed TWDT,
//           reboots, prints TIMERS_REBOOTED/TIMERS_DONE. Former
//           TWDT_NOT_BITTEN live assert + BLOCKED-skip bite cell merged
//           into the one live cell below.)
//   PSRAM   coreboard1 preset per evidence FE recipe. The pinned wasm
//           bridge has NO coreboard1 branch (allowlist esp32s31/s31/
//           mosaico; BoardInputs::function_coreboard_1 is CLI-only in
//           esp32s31/src/soc.rs:250), so this cell uses the FE runner's
//           default-off s31Board:'mosaico' attr (BoardInputs::
//           mosaico_gd25q128: 16 MiB in-package PSRAM). PROVEN
//           2026-12-15 on pin 2c2f2aa2: density reads 0x05, 16 MiB
//           found, RW pattern exact, PSRAM_DONE (vendor reads UNKNOWN
//           on mosaico vs AP on coreboard1 — size/RW are the asserts).
//   Touch   bare-register baseline PASS (pads stable 1000, int_raw=0xb);
//           IDF driver PROVEN on pin 3e5a3aa0 2026-12-15 (RTC_FAST
//           calibration dd3e689a-content landed: new_controller err=0x0,
//           TOUCH_DONE; live run 2 passed/1 skipped PW_RC=0); host seam:
//           FE runner driveEsp32Touch now drives esp32s31 GPIO6-19
//           (esp32sc-runner.ts) -> bridge_touch_set; host drive PROVEN
//           live pin 3887ce52 (pad0=300 vs 1000, TOUCH_ALL int_raw=0x7);
//           host cell LIVE PASS (fixture terminal token is TOUCH_BAD when
//           pad0 touched — main.c ok requires pad0==1000 for TOUCH_DONE;
//           earlier "stall" was the cell needling DONE, see cell).
//   DAC     latch PASS (dc1=0x800/dc2=0x123 readbacks); DAC->ADC loopback
//           LIVE at pin 5bf4cf95 (SarAdcS31 now samples the bus-synced
//           DacS31::adc_feed_volts latch on ADC2_CH0/1; ADC2_RAW raw=2048
//           exact for DC_1=0x800 — see cells below). DAC PDMA streaming
//           is LIVE at pin 696796cd (repin-30, engine 2d571062+): the
//           raw-register guest `s31-dacpdma` streams its 8-entry u16
//           table through LP-GDMA OUT trigger 1 to DAC0 and reads it
//           back in order on ADC2_CH0, ending PDMA_EMPTY/INT_RAW bit31;
//           fixture + NOTICE commit beside this cell (the DAC matrix row
//           flips ✅ on that browser PASS). ASSUMED framing (UNSOURCED at
//           IDF master f4af9832, dac_reg.h literally "need_des"): FIFO
//           depth 16 u16, PDMA_EMPTY = underrun latch set by a timer pop
//           on an empty FIFO; sourced mechanics in engine
//           docs/evidence/s31-dac-pdma-streaming/README.md.
//   Camera  init PASS (esp_cam_new_dvp_ctlr + enable err=0x0); capture
//           BLOCKED-skip (no SCCB sensor / DVP source at the pin).
// Sweep-N1 pin-ancestry re-check (2026-12-15, engine repo): pin
// 2c2f2aa2... is built from engine md 75adb3bf (wt-esp32-repin5
// f63689cd). Verified by ancestry: TSENS conversion fix 8729296c IS
// in that base; MWDT tick pump a3acd271 and RTC_FAST calibration
// 81311e4f are NOT (both post-date 75adb3bf). Per-cell consequence:
// the TWDT-bite, touch-driver and DAC-loopback BLOCKED-skips below
// stay exactly as written — no driver-path assert is un-skipped on
// this pin, and no live assert is loosened. (Touch driver+host seam
// superseded on later pins: RTC_FAST calibration + runner esp32s31 touch
// pads landed; live cells below.)
// =====================================================================
async function runS31Fixture(page, fixture, needle, extraAttrs = {}) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), {
    components: [{
      id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
      attrs: { firmware: `/firmware/esp32s31-${fixture}-fixture.bin`, ...extraAttrs },
    }],
    wires: [],
    code: '// fixed IDF firmware (FIXEDBIN)',
  });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((n) => window.OpenHWE2E.run({
    forMs: 120000, serialNeedle: n, telemetryMode: 'detail',
  }), needle);
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  const serial = snapSerial + String(verdict.serial || '');
  console.log(`D3_S31_${fixture.toUpperCase()}`, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, tail: serial.slice(-700),
  }).slice(0, 1800));
  return { verdict, serial };
}

const s31On = () => groupOn('s31') && (!CHIP_ONLY || CHIP_ONLY === 's31');

test.describe('D3 S31 FIXEDBIN fixtures #2 (LEDC)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'D3S31'); });

  test('S31 LEDC IDF driver: get_freq=5000 exact, DUTY_R=512<<4, IRQ bit4', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    const { verdict, serial } = await runS31Fixture(page, 'ledc', 'LEDC_DONE');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('LEDC_TIMER_CFG err=0x0 get_freq=5000');
    expect(serial).toContain('DUTY=0x00002000 DUTY_R=0x00002000');
    expect(serial).toContain('LEDC_INT_RAW=0x00000010');
    expect(serial).toContain('LEDC_DONE');
    await stopPage(page);
  });
});

test.describe('D3 S31 FIXEDBIN fixtures #2 (timers)', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'D3S31'); });

  test('S31 esp_timer periodic + TWDT bite: 10 ticks / 1050 ms, watchdog reboot, TIMERS_DONE', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    // Pin 34d06c9c (engine base 17a74327): the MWDT tick pump landed
    // (esp32s31 periph.rs advance_cpu -> wdt.advance_xtal, soc.rs
    // wdt_counting/cycles_until_wdt_stage in the tick path), so the
    // former BLOCKED-skip bite cell is now the live expectation and
    // the old TWDT_NOT_BITTEN assert is stale (verified 2026-12-15:
    // TWDT_NOT_BITTEN needle misses, TIMERS_DONE needle passes with
    // TIMERS_REBOOTED in serial). One fresh run covers both boots:
    // boot 1 esp_timer count + TWDT arm spin -> bite -> boot 2
    // TIMERS_REBOOTED/TIMERS_DONE.
    const { verdict, serial } = await runS31Fixture(page, 'timers', 'TIMERS_DONE');
    console.log('D3_S31_TIMERS_LINES', JSON.stringify(
      [...serial.matchAll(/TIMERS_BOOT[^\r\n]*|TIMER_COUNT[^\r\n]*|TWDT_[A-Z_]+[^\r\n]*|TIMERS_REBOOTED|TIMERS_DONE/g)].map((m) => m[0]).slice(0, 30),
    ));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Capture-window adaptation (mirrors the sleep cell in
    // esp32sim-s31-fixtures3.spec.js): boot-1's TIMERS_BOOT count=1 scrolls out of the
    // snapshot/verdict windows amid boot-2 spam; boot-2's count=2 is
    // the stable token and itself proves RTC_NOINIT retention across
    // the TWDT reset (unproven until the pump landed, per the former
    // skip comment). TIMER_COUNT survives in both windows.
    expect(serial).toContain('TIMERS_BOOT count=2');
    expect(serial).toContain('TIMER_COUNT after_1050ms=10');
    expect(serial).toContain('TIMERS_REBOOTED');
    expect(serial).toContain('TIMERS_DONE');
    await stopPage(page);
  });
});

test.describe('D3 S31 FIXEDBIN fixtures #2 (PSRAM)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'D3S31'); });

  test('S31 PSRAM octal probe: 16 MiB found + RW pattern exact (mosaico preset)', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    const { verdict, serial } = await runS31Fixture(page, 'psram', 'PSRAM_DONE', { s31Board: 'mosaico' });
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('Found 16MB PSRAM device');
    expect(serial).toContain('PSRAM_RW v0=0xdead0001 v1=0xbeef0002 vlast=0xcafe0003');
    expect(serial).toContain('PSRAM_FOUND size=16777216 mib=16 OK');
    expect(serial).toContain('PSRAM_DONE');
    await stopPage(page);
  });
});

test.describe('D3 S31 FIXEDBIN fixtures #2 (touch)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'D3S31'); });

  test('S31 touch bare registers: pads stable 1000, int_raw=0xb, TOUCH_DONE', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    const { verdict, serial } = await runS31Fixture(page, 'touch', 'TOUCH_DONE');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('TOUCH_REG rep=0 pad0=1000 pad1=1000');
    expect(serial).toContain('int_raw=0x0000000b');
    expect(serial).toContain('TOUCH_DONE');
    await stopPage(page);
  });

  test('S31 touch IDF driver: new_controller err=0x0 on pin 3887ce52 (RTC_FAST calibration landed)', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    const { verdict, serial } = await runS31Fixture(page, 'touch', 'TOUCH_DONE');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('TOUCH_DRV new_controller err=0x0');
    expect(serial).toContain('TOUCH_DONE');
    await stopPage(page);
  });

  test('S31 touch host seam: HIGH switch on GPIO6 reads touched (pad0=300, fixture ends TOUCH_BAD by design)', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    test.setTimeout(900000);
    // Real runner path (mirrors esp32-virt-sleep-touch S3 recipe): slide
    // switch value '1' wires 3V3 to its wiper (pin 2); wiper net voltage
    // >1.0V makes driveEsp32Touch call esp32sim_bridge_touch_set(GPIO6,1).
    // Fixture bare section then reads TOUCH_REG reps (untouched pad0=1000;
    // touched pad0=300 measured on pin 3887ce52). int_raw stays 0x0000000b
    // on TOUCH_REG reps (measured); TOUCH_ALL int_raw=0x00000007 (bit2).
    // TERMINAL TOKEN: fixture main.c:114 ok=(first==1000 && last==1000 &&
    // CHN_STATUS bit15) -> TOUCH_DONE only when pad0 is UNTOUCHED; a
    // host-touched pad0=300 therefore ends TOUCH_BAD (printed immediately
    // after TOUCH_ALL) — the earlier "stall" was this cell waiting on the
    // wrong needle (TOUCH_DONE) while TOUCH_BAD sat in the serial.
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100, attrs: { firmware: '/firmware/esp32s31-touch-fixture.bin' } },
        { id: 'sw1', type: 'openhw-slide-switch', attrs: { value: '1' }, x: 450, y: 120 },
      ],
      wires: [
        { from: 'board1:3V3', to: 'sw1:3' },
        { from: 'board1:GND.1', to: 'sw1:1' },
        { from: 'sw1:2', to: 'board1:GPIO6' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN)',
    }));
    expect(setup.ok).toBe(true);
    // Budget 240000 (vs 120000 bare/driver): switch+wire circuit slows the
    // per-tick electrical solve; measured pin 3887ce52: at 120000 run
    // expired after rep=2, at 240000 TOUCH_ALL+TOUCH_BAD reached.
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 240000, serialNeedle: 'TOUCH_BAD', telemetryMode: 'detail',
    }));
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    const serial = snapSerial + String(verdict.serial || '');
    console.log('D3_S31_TOUCH_HOST', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: [...serial.matchAll(/TOUCH_(?:REG|ALL|DONE|BAD|DRV|DRIVER|RAW)[^\r\n]*/g)].map((m) => m[0]).slice(0, 40),
      tail: serial.slice(-1200),
    }).slice(0, 2800));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    const reps = [...serial.matchAll(/TOUCH_REG rep=\d+ pad0=(\d+) pad1=(\d+) chn=0x[0-9a-f]+ int_raw=0x([0-9a-f]+)/g)];
    expect(reps.length).toBeGreaterThan(0);
    // Untouched baseline is pad0=1000 on every rep (bare cell above); the
    // host-driven pad must read touched (300 measured) on some rep, while
    // the undriven pad1 stays 1000. int_raw is 0xb touched or untouched.
    expect(reps.some((m) => Number(m[1]) < 500 && Number(m[2]) === 1000)).toBe(true);
    expect(serial).toContain('TOUCH_ALL chn=0x0000ffff int_raw=0x00000007 pad0=300 pad14=1000');
    // Terminal token in the touched case (main.c:114, see above): DONE
    // requires pad0==1000, so host-touched pad0=300 ends TOUCH_BAD.
    expect(serial).toContain('TOUCH_BAD');
    await stopPage(page);
  });
});

test.describe('D3 S31 FIXEDBIN fixtures #2 (DAC)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'D3S31'); });

  test('S31 DAC latch readbacks exact: dc1=0x800 dc2=0x123, latch2 0x0/0xfff', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    const { verdict, serial } = await runS31Fixture(page, 'dac', 'DAC_DONE');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('DAC_LATCH1 val=0x00123800 dc1=0x800 dc2=0x123');
    expect(serial).toContain('DAC_LATCH2 val=0x00fff000 dc1=0x0 dc2=0xfff');
    // DAC->ADC2 loopback is live at pin 5bf4cf95 (repin-22, engine
    // cce5ffa5: bus syncs DacS31::adc_feed_volts into SarAdcS31 dac_feed,
    // analog_sensors.rs SarAdcS31::step ADC2_CH0/1): the powered SINTX
    // latch DC_1=0x800 reads back through the IDF adc_oneshot driver as
    // raw=2048 on all three conversions (pre-fix run asserted raw=0 and
    // failed verbatim on raw=2048; loopback cell below now LIVE).
    expect(serial).toContain('ADC2_RAW i=0 err=0x0 raw=2048');
    expect(serial).toContain('ADC2_RAW i=1 err=0x0 raw=2048');
    expect(serial).toContain('ADC2_RAW i=2 err=0x0 raw=2048');
    expect(serial).toContain('DAC_DONE');
    await stopPage(page);
  });

  // LIVE at pin 5bf4cf95 (was BLOCKED-skip citing the pre-loopback pin
  // where SarAdcS31 never consulted DacS31::sintx_dc). Engine now wires
  // the powered SINTX latch (adc_feed_volts, code*3.3/4095 V) into
  // ADC2_CH0/CH1; the fixture powers XPD_PAD1/2, selects SINTX and
  // latches DC_1=0x800 before adc_oneshot_read, so exact raw=2048.
  // This proves latch+loopback only. The DAC matrix row's PDMA evidence
  // for S31 is the raw-register streaming cell below (fixture
  // public/firmware/esp32s31-dacpdma-fixture.bin, sha256 d0f6251a...,
  // rebuilt byte-identical from IDF v6.1 pin fff9895c; ASSUMED FIFO
  // depth 16 u16 + PDMA_EMPTY underrun latch per engine
  // docs/evidence/s31-dac-pdma-streaming/README.md).
  test('S31 DAC->ADC loopback: ADC2_CH0 reads DC_1=0x800 exact (raw=2048)', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    const { verdict, serial } = await runS31Fixture(page, 'dac', 'DAC_DONE');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('DAC_LATCH3 val=0x00000800');
    expect(serial).toContain('ADC2_RAW i=0 err=0x0 raw=2048');
    expect(serial).toContain('ADC2_RAW i=1 err=0x0 raw=2048');
    expect(serial).toContain('ADC2_RAW i=2 err=0x0 raw=2048');
    expect(serial).toContain('DAC_DONE');
    await stopPage(page);
  });

  // S31 DAC PDMA streaming: raw-register guest (engine tools/s31-dacpdma,
  // IDF v6.1 pin fff9895c, merged sha256 d0f6251a...) runs the IDF master
  // dac_dma.c sequence — RESET_FIFO, LP-GDMA OUT ch0 trigger DAC0=1 with a
  // 16-byte u16 table descriptor, then PDMA_TIMER_CFG TARGET 4000 +
  // TIMER_EN/TRANS — and reads ADC2_CH0 back through the engine's DAC->ADC
  // loopback. Asserts the native-guest serial verbatim, including the 8
  // distinct codes in order, GDMA done flags gdma_raw=0xb and the latched
  // underrun interrupt dac_int_raw=0x80000000 (PDMA_EMPTY bit31).
  // ASSUMED (unsourced at IDF master f4af9832, dac_reg.h "need_des"):
  // FIFO depth 16 u16 samples; PDMA_EMPTY is an underrun latch set by a
  // timer pop on an empty FIFO. Sourced mechanics (registers, GDMA
  // trigger, start order, unshifted u16 samples, rate) are tabulated in
  // engine docs/evidence/s31-dac-pdma-streaming/README.md.
  test('S31 DAC PDMA streaming: 8 u16 codes in order via LP-GDMA+ADC2 loopback, gdma_raw=0xb dac_int_raw=0x80000000', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    const { verdict, serial } = await runS31Fixture(page, 'dacpdma', 'DACPDMA_DONE');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('DACPDMA_START');
    const codes = ['0x000', '0x400', '0x800', '0xfff', '0x123', '0x321', '0x222', '0x111'];
    for (let i = 0; i < codes.length; i++) {
      expect(serial).toContain(`DACPDMA_SEQ i=${i} code=${codes[i]}`);
    }
    expect(serial).toContain('DACPDMA_STREAM n=8 first=0x000 last=0x111 crc=0x0e542535 gdma_raw=0xb dac_int_raw=0x80000000');
    expect(serial).toContain('DACPDMA_DONE');
    await stopPage(page);
  });
});

test.describe('D3 S31 FIXEDBIN fixtures #2 (camera init)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'D3S31'); });

  test('S31 camera DVP create+enable err=0x0 (CAM_DONE, no frames asserted)', async ({ page }) => {
    test.skip(!s31On(), 'D3_ONLY/D3_CHIP filter');
    const { verdict, serial } = await runS31Fixture(page, 'cam', 'CAM_DONE');
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('CAM_NEW err=0x0');
    expect(serial).toContain('CAM_ENABLE err=0x0');
    expect(serial).toContain('CAM_CTRL_AFTER_EN=0x00000000');
    expect(serial).toContain('CAM_DONE');
    await stopPage(page);
  });

  test.skip('S31 camera capture (BLOCKED: no SCCB sensor / DVP signal source fixture at the pin)', async ({ page }) => {
    expect(true).toBe(false);
  });
});
