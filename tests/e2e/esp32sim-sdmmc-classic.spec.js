import { test, expect } from '@playwright/test';

// Classic ESP32 / ESP32-SC / ESP32-CAM SDMMC host browser cells
// (FEATURES.md SDMMC row, classic columns). Same raw-register recipe
// as esp32sim-sdmmc-s3.spec.js (CMD0 -> CMD8 -> CMD55/ACMD41 -> CMD2
// -> CMD3 -> CMD7 -> CMD24 write block 5 (IDMAC) -> CMD17 read block
// 5 -> byte-exact compare), at the classic SDMMC base 0x3ff68000
// (DR_REG_SDMMC_BASE). No GPIO-matrix clock routing: on classic the
// card answers on slot 0 (esp32/src/soc.rs attach_sd_card override:
// "the classic host's clock/cmd/data are IO_MUX pins" — unlike S3's
// matrix-clocked slot 1). Engine proof: esp32/src/bus.rs
// classic_sdmmc_bus_cmd24_write_cmd17_read_round_trip_byte_exact +
// wasm/src/machine.rs load_kind8_attaches_an_sd_card_that_answers_cmd8
// (classic half). The FE runner forwards sdcard:1 as engine load
// kind 8 for chips esp32/esp32cam (esp32sc-runner.ts sdcard gate).
// Older docs claimed classic SDMMC was unwired (bus never drives
// sdmmc.run / no attach override) — that predates the squashed
// engine md 56536022 that pin f09555bf was built from; these cells
// re-prove the current truth either way and fail loudly if not.
const CODE = [
  'static volatile uint32_t *const SDMM = (volatile uint32_t*)0x3ff68000u;',
  'enum { R_CTRL=0x00, R_CLKDIV=0x08, R_BLKSIZ=0x1c, R_BYTCNT=0x20, R_INTMASK=0x24, R_CMDARG=0x28, R_CMD=0x2c, R_RESP0=0x30, R_RINTSTS=0x44, R_BMOD=0x80, R_PLDMND=0x84, R_DBADDR=0x88, R_IDSTS=0x8c, R_IDINTEN=0x90 };',
  'static uint32_t rd(uint32_t off){ return SDMM[off>>2]; }',
  'static void wr(uint32_t off, uint32_t v){ SDMM[off>>2]=v; }',
  'static uint32_t sendCmd(uint32_t idx, uint32_t arg, uint32_t flags){',
  '  wr(R_RINTSTS, 0xFFFFFFFFu); wr(R_CMDARG, arg);',
  // Classic native proof (esp32/src/bus.rs) writes (1<<31)|flags|idx
  // with NO bit16 (the S3 spec stimulus carries (1u<<16)); bit16 here
  // made CMD8 time out (RINTSTS=0x104) with the card silent.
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

const CELLS = [
  { key: 'esp32', type: 'openhw-esp32' },
  { key: 'sc', type: 'openhw-esp32sc' },
  { key: 'cam', type: 'openhw-esp32-cam' },
];
const ONLY = process.env.ESP32SIM_SDMMC_CLASSIC_ONLY || '';
const CASES = ONLY ? CELLS.filter((c) => c.key === ONLY) : CELLS;

for (const cell of CASES) {
  test.describe(`Classic SDMMC host (${cell.key})`, () => {
    test.setTimeout(300000);
    test.beforeEach(async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
    });

    test(`${cell.type} init handshake + IDMAC block write/readback byte-exact`, async ({ page }) => {
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
      });
      page.on('pageerror', (e) => console.log('SDMMC_PAGEERROR:', String(e.message || e).slice(0, 300)));
      page.on('console', (m) => {
        const t = m.text();
        if (/sdmmc card image|Esp32ScRunner/i.test(t)) console.log('SDMMC_CONSOLE:', t.slice(0, 300));
      });
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      await page.waitForTimeout(2000);
      const setup = await page.evaluate(({ code, type }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board1', type, attrs: { sdcard: '1' }, x: 100, y: 100 },
        ],
        wires: [],
        code,
      }), { code: CODE, type: cell.type });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, selectTelemetry: [], serialNeedle: 'SDMMC_DONE', telemetryMode: 'detail',
      }));
      expect(verdict.ok).toBe(true);
      console.log(`SDMMC-${cell.key} verdict:`, JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
      console.log(`SDMMC-${cell.key} serial:`, (verdict.serial || '').slice(0, 900));
      const serial = verdict.serial || '';
      expect(serial).toContain('SDMMC_CMD0=4');
      expect(serial).toContain('SDMMC_CMD8=4');
      expect(serial).toContain('SDMMC_RESP0=1AA');
      expect(serial).toContain('SDMMC_BAD:0');
      expect(serial).toContain('SDMMC_DONE');
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  });
}
