import { test, expect } from '@playwright/test';

// ESP32-S3 SDMMC host browser cell (FEATURES.md SDMMC row, S3 column).
// Virtual component: the engine's SdCard (MemStore) attached by the
// runner through esp32sim_load kind 8 when the board carries sdcard:1.
// The card answers on slot 1, whose clock (SDHOST_CCLK_OUT_2, GPIO
// matrix signal 173) the guest routes to GPIO36 — the same routing the
// engine proof uses (esp32s3/src/bus/usb_sd_tests.rs:
// the_card_answers_on_the_slot_the_matrix_clocks).
// Guest firmware is a raw-register stimulus (esp32-dac pattern): the
// Arduino SD_MMC driver path is not exercised; every step below mirrors
// the engine host-model sequence (esp-periph/tests/sdmmc.rs host_to_tran
// + arm + CMD24/CMD17) register for register, with printed readbacks:
//   CMD0 -> CMD8 (R7 echo 0x1aa) -> CMD55/ACMD41 (OCR done) ->
//   CMD2 -> CMD3 (RCA) -> CMD7 select ->
//   CMD24 write block 5 (IDMAC) -> CMD17 read block 5 (IDMAC) ->
//   byte-exact compare (SDMMC_BAD:0).
// Register map: SDMMC base 0x60028000 (IDF v5.5.4 reg_base.h, cited in
// esp32s3/src/periph.rs); offsets/bits from esp-periph sdmmc.rs reg/int
// constants (IDF v5.5.4 sdmmc_reg.h).
const CODE = [
  'static volatile uint32_t *const SDMM = (volatile uint32_t*)0x60028000u;',
  'static volatile uint32_t *const GPIO_OUT_SEL = (volatile uint32_t*)0x60004554u;',
  'enum { R_CTRL=0x00, R_CLKDIV=0x08, R_BLKSIZ=0x1c, R_BYTCNT=0x20, R_INTMASK=0x24, R_CMDARG=0x28, R_CMD=0x2c, R_RESP0=0x30, R_RINTSTS=0x44, R_BMOD=0x80, R_PLDMND=0x84, R_DBADDR=0x88, R_IDSTS=0x8c, R_IDINTEN=0x90 };',
  'static uint32_t rd(uint32_t off){ return SDMM[off>>2]; }',
  'static void wr(uint32_t off, uint32_t v){ SDMM[off>>2]=v; }',
  'static uint32_t sendCmd(uint32_t idx, uint32_t arg, uint32_t flags){',
  '  wr(R_RINTSTS, 0xFFFFFFFFu); wr(R_CMDARG, arg);',
  '  wr(R_CMD, (1u<<31) | (1u<<16) | flags | idx);',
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
  '  GPIO_OUT_SEL[36] = 173;',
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

test.describe('ESP32-S3 SDMMC host (raw registers + engine SdCard)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('init handshake + IDMAC block write/readback byte-exact', async ({ page }) => {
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
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'board1', type: 'openhw-esp32s3', attrs: { sdcard: '1' }, x: 100, y: 100 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, selectTelemetry: [], serialNeedle: 'SDMMC_DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('SDMMC-S3 verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('SDMMC-S3 serial:', (verdict.serial || '').slice(0, 900));
    const serial = verdict.serial || '';
    expect(serial).toContain('SDMMC_CTRL=10');
    expect(serial).toContain('SDMMC_CMD0=4');
    expect(serial).toContain('SDMMC_CMD8=4');
    expect(serial).toContain('SDMMC_RESP0=1AA');
    expect(serial).toContain('SDMMC_BAD:0');
    expect(serial).toContain('SDMMC_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
