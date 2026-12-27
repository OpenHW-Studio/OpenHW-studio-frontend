import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// Sweep-C2 system/security remainder cells (agent/sweep-c2, pin b06d3b65).
// Rows: flash encryption + secure boot readbacks (all chips), AES/SHA/RSA
// CAM/P4/H2 (+ S31 FIXEDBIN cell lives in esp32s31-crypto-etm.spec.js),
// PSRAM C5/P4 compile+runtime probes, Sleep C5/P4/H2 (Arduino esp_sleep
// timer wakeup light+deep, 500 ms <1 s stimulus per the fe-seams fix),
// LP/ULP remainders (CAM classic-ULP image reuse, S3 ULP-RISC-V FIXEDBIN).
// Coordination: sweep-system owns S3/C3/C6/CAM sleep + timers + classic
// ULP (esp32-ulp-lp.spec.js on agent/sweep-system) — the CAM ULP cell
// here reuses that lane's committed image (public/firmware/
// esp32-ulp-adc-flash.bin, NOTICE next to it) on the cam board type;
// reproof-2 owns the classic cell itself. Nothing here edits their files.
//
// Flash-encryption / secure-boot semantics: READBACK ONLY. Enabling
// either burns eFuses (irreversible, and the bricks the running image
// unless the whole flash is pre-encrypted/signed) — out of scope by the
// lane brief. The guest prints esp_flash_encryption_enabled(),
// esp_get_flash_encryption_mode() (0=DISABLED) and
// esp_secure_boot_enabled() from the Arduino-bundled IDF headers
// (bootloader_support/include/esp_flash_encrypt.h:40,161 and
// esp_secure_boot.h:99 in arduino-esp32 3.3.10 per-chip SDK libs).
// Local compile evidence before authoring (arduino-cli 1.5.1, core
// 3.3.10): secread sketch rc=0 on esp32/esp32s3/esp32c3/esp32c6/
// esp32c5/esp32p4(2M,minimal)/esp32h2/esp32cam; sleep sketch rc=0 on
// C5/P4/H2; crypto sketch rc=0 on CAM/P4/H2; psram sketch rc=0 with
// PSRAM=enabled on C5 and P4, and H2 rejects the option (no PSRAM menu
// in boards.txt for esp32h2 — no PSRAM silicon).
// Env: SWEEP_ONLY=secread|crypto|sleep|psram|ulp  SWEEP_CHIP=<key>

const ONLY = process.env.SWEEP_ONLY || '';
const CHIP_ONLY = process.env.SWEEP_CHIP || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);
const onlyOk = (row) => !ONLY || ONLY === row;

const SECREAD_CODE = [
  '#include "esp_flash_encrypt.h"',
  '#include "esp_secure_boot.h"',
  'void setup(){',
  '  Serial.begin(115200); delay(200);',
  '  Serial.println("SEC_READY");',
  '  Serial.print("FLASHENC_ENABLED="); Serial.println(esp_flash_encryption_enabled()?1:0);',
  '  Serial.print("FLASHENC_MODE="); Serial.println((int)esp_get_flash_encryption_mode());',
  '  Serial.print("SECBOOT_ENABLED="); Serial.println(esp_secure_boot_enabled()?1:0);',
  '  Serial.println("SEC_DONE");',
  '}',
  'void loop(){delay(2000);}',
].join('\n');

// Verbatim from esp32-crypto-chips.spec.js (S3/C3/C6) — only board/FQBN differ.
const CRYPTO_CODE = [
  '#include "mbedtls/sha256.h"',
  '#include "mbedtls/aes.h"',
  'uint32_t crc32(const uint8_t *d,int n){uint32_t c=0xFFFFFFFF;for(int i=0;i<n;i++){c^=d[i];for(int k=0;k<8;k++)c=(c>>1)^(0xEDB88320&(0-(c&1)));}return ~c;}',
  'void hex32(const uint8_t *p,int n){for(int i=0;i<n;i++){if(p[i]<16)Serial.print("0");Serial.print(p[i],HEX);}}',
  'void setup(){',
  '  Serial.begin(115200); Serial.println("CRYPTO_READY");',
  '  uint8_t out[32]; mbedtls_sha256((const uint8_t*)"abc",3,out,0);',
  '  Serial.print("ESP_SHA256:"); hex32(out,32); Serial.println("");',
  '  uint8_t key[16]; for(int i=0;i<16;i++) key[i]=(uint8_t)i;',
  '  uint8_t pt[16]={0x00,0x11,0x22,0x33,0x44,0x55,0x66,0x77,0x88,0x99,0xaa,0xbb,0xcc,0xdd,0xee,0xff};',
  '  uint8_t ct[16]; mbedtls_aes_context aes; mbedtls_aes_init(&aes);',
  '  mbedtls_aes_setkey_enc(&aes,key,128);',
  '  mbedtls_aes_crypt_ecb(&aes,MBEDTLS_AES_ENCRYPT,pt,ct);',
  '  mbedtls_aes_free(&aes);',
  '  Serial.print("ESP_AES128:"); hex32(ct,16); Serial.println("");',
  '  uint32_t c=crc32((const uint8_t*)"123456789",9);',
  '  Serial.print("ESP_CRC32:"); Serial.println(c,HEX);',
  '  Serial.println("CRYPTO_DONE");',
  '}',
  'void loop(){delay(2000);}',
].join('\n');

// One boot: light-sleep timer wake (cause printed), then deep-sleep
// timer wake (reboot; second boot prints DEEP_BOOT timer=1 + SLEEP_WOKE
// and halts). 500 ms stimulus stays inside the 1 s RTCWDT safety net.
const SLEEP_CODE = 'void setup(){Serial.begin(115200);delay(200);int cause=(int)esp_sleep_get_wakeup_cause();Serial.print("DEEP_BOOT reason=");Serial.print((int)esp_reset_reason());Serial.print(" cause=");Serial.print(cause);Serial.print(" timer=");Serial.println(cause==(int)ESP_SLEEP_WAKEUP_TIMER);if(cause==(int)ESP_SLEEP_WAKEUP_TIMER){Serial.println("SLEEP_WOKE");for(;;){delay(1000);}}Serial.println("LIGHT_ENTER");esp_sleep_enable_timer_wakeup(500000);esp_light_sleep_start();Serial.print("SLEEP_LIGHT_WOKE cause=");Serial.println((int)esp_sleep_get_wakeup_cause());Serial.println("LIGHT_DONE");esp_sleep_enable_timer_wakeup(500000);Serial.println("DEEP_ENTER");esp_deep_sleep_start();}\nvoid loop(){delay(2000);}\n';

// Verbatim stimulus from esp32sim-psram.spec.js.
const PSRAM_CODE = [
  '#include <Arduino.h>',
  '#include "esp_psram.h"',
  '#include "esp_heap_caps.h"',
  'static uint8_t pat(uint32_t i){ return (uint8_t)((i * 2654435761u >> 24) ^ (i >> 3) ^ 0xA5u); }',
  'void setup(){',
  '  Serial.begin(115200);',
  '  Serial.println("PSRAM_READY");',
  '  Serial.print("FOUND0="); Serial.println(psramFound() ? 1 : 0);',
  '  esp_err_t e = esp_psram_init();',
  '  Serial.print("PSRAM_INIT="); Serial.println((int)e);',
  '  Serial.print("FOUND1="); Serial.println(psramFound() ? 1 : 0);',
  '  Serial.print("PSRAM_SIZE="); Serial.println((unsigned long)ESP.getPsramSize());',
  '  uint8_t *p = (uint8_t*)heap_caps_malloc(256*1024, MALLOC_CAP_SPIRAM);',
  '  Serial.print("PSRAM_PTR=0x"); Serial.println(p ? (uint32_t)p : 0, HEX);',
  '  if(!p){ Serial.println("PSRAM_BAD:-1"); Serial.println("PSRAM_DONE"); return; }',
  '  for(uint32_t i=0;i<256*1024;i+=4096){ p[i]=pat(i); p[i+2048]=pat(i+2048); }',
  '  int bad=0;',
  '  for(uint32_t i=0;i<256*1024;i+=4096){ if(p[i]!=pat(i)) bad++; if(p[i+2048]!=pat(i+2048)) bad++; }',
  '  Serial.print("PSRAM_BAD:"); Serial.println(bad);',
  '  Serial.println("PSRAM_DONE");',
  '}',
  'void loop(){ delay(1000); }',
].join('\n') + '\n';

const SECREAD_CHIPS = [
  { key: 'esp32', type: 'openhw-esp32' },
  { key: 'sc', type: 'openhw-esp32sc' },
  { key: 'cam', type: 'openhw-esp32-cam' },
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6' },
  { key: 'c5', type: 'openhw-esp32c5' },
  { key: 'p4', type: 'openhw-esp32p4' },
  { key: 'h2', type: 'openhw-esp32h2' },
];

const CRYPTO_CHIPS = [
  { key: 'cam', type: 'openhw-esp32-cam' },
  // P4 un-skip attempt on pin 2c2f2aa2 (repin-5: AES block mounted).
  // Was BLOCKED-engine on b06d3b65: correct ESP_SHA256 KAT printed,
  // then stall before ESP_AES128 within 180 s (plain-fallback machine).
  { key: 'p4', type: 'openhw-esp32p4' },
  { key: 'h2', type: 'openhw-esp32h2' },
];

const SLEEP_CHIPS = [
  // C5 BLOCKED-engine (clean runs on pins 3a8cd6c2 AND 2c2f2aa2,
  // 2026-12-15, identical signature both pins): first-boot panic dump
  // (MCAUSE 0x18, MTVAL 0 on 3a8) + Rebooting; second boot prints
  // "DEEP_BOOT reason=5 cause=0 timer=0" then LIGHT_ENTER and
  // esp_light_sleep_start never returns (no SLEEP_LIGHT_WOKE in 180 s).
  // P4/H2 pass on 2c2f2aa2 (boots (1,0,0)->(8,4,1), LIGHT_WOKE
  // cause=4) — C5-specific engine gap, do not loosen.
  { key: 'c5', type: 'openhw-esp32c5', skip: 'BLOCKED-engine: C5 panic dump (MCAUSE 0x18) + Rebooting, then DEEP_BOOT reason=5 + LIGHT_ENTER stall, no wake on pins 3a8cd6c2/2c2f2aa2' },
  // P4/H2 un-skip attempts on pin 2c2f2aa2 (repin-5: PMU sleep
  // models). Was BLOCKED-engine on b06d3b65: P4 LIGHT_ENTER then
  // esp_light_sleep_start never returns; H2 light-sleep entry
  // guest-crash loop (dump + rst:0xc SW_CPU, Saved PC 0x400031b6).
  { key: 'p4', type: 'openhw-esp32p4' },
  { key: 'h2', type: 'openhw-esp32h2' },
];

const PSRAM_CHIPS = [
  // PSRAM PASS on pin 59d87497 (repin-6: engine C5 sizing+CS1 guard,
  // P4 MR2 coherence): C5 FOUND1=1 PSRAM_SIZE=8388608 BAD:0; P4
  // FOUND1=1 PSRAM_SIZE=16777216 BAD:0 (psramMb=16). The earlier
  // 2c2f2aa2 BLOCKED reads were: C5 a genuine Store-access-fault
  // panic (MCAUSE 0x7 MTVAL 0x42040000 MEPC 0x4200cda6) that this
  // pin's C5 sizing fix resolves; P4 zero-serial was an FE bug —
  // hardwareUtils colon-appended fqbnOpts onto the optioned P4 base
  // FQBN (invalid two-segment FQBN, compile rejected) — fixed by
  // comma-joining (commit f6da4de5); C5 cell re-passed post-fix as
  // the plain-base regression.
  { key: 'c5', type: 'openhw-esp32c5', attrs: { fqbnOpts: 'PSRAM=enabled', psramMb: '8' } },
  { key: 'p4', type: 'openhw-esp32p4', attrs: { fqbnOpts: 'PSRAM=enabled', psramMb: '16' } },
];

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

async function setupPage(page, tag) {
  page.on('pageerror', (e) => console.log(`${tag}_PAGEERROR:`, String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log(`${tag}_CONSOLE:`, t.slice(0, 350));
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

async function runSketch(page, tag, cfg, { needle, forMs = 90000 } = {}) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), cfg);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), {
    forMs, ...(needle ? { serialNeedle: needle } : {}), telemetryMode: 'detail',
  });
  console.log(`${tag}_VERDICT`, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    tail: String(verdict.serial || '').slice(-400),
  }));
  const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
  const all = `${String(verdict.serial || '')}\n${String(snap?.serialText || '')}`;
  dumpSerial(`${tag}-serial.txt`, all);
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  return { verdict, all, snap };
}

test.describe('sweep-c2 flash-encryption + secure-boot readbacks', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'C2SEC'); });

  for (const chip of pick(SECREAD_CHIPS)) {
    test(`flash-enc/secboot readback on ${chip.type}`, async ({ page }) => {
      test.skip(!onlyOk('secread'), 'SWEEP_ONLY filter');
      const { verdict, all } = await runSketch(page, `C2SEC-${chip.key}`, {
        components: [{ id: 'board1', type: chip.type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code: SECREAD_CODE,
      }, { needle: 'SEC_DONE', forMs: 60000 });
      console.log(`C2SEC-${chip.key} SERIAL`, all.slice(0, 800));
      // Nothing enrolled/burned on any chip: both readbacks are the
      // disabled state, exactly as printed (never loosened).
      expect(all).toContain('FLASHENC_ENABLED=0');
      expect(all).toContain('FLASHENC_MODE=0');
      expect(all).toContain('SECBOOT_ENABLED=0');
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log(`C2SEC-${chip.key} FQBN`, JSON.stringify({ fqbn: probe?.fqbn }));
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1200);
    });
  }

  // S31: no Arduino target (boards.txt in arduino-esp32 3.3.10 has no
  // esp32s31 row) and no FIXEDBIN fixture with these readbacks in
  // esp32s31/firmware/ or public/firmware/ — IDF v6.1 guest build is
  // the missing piece (recipe in esp32s31-crypto-etm-NOTICE.txt).
  test.skip('flash-enc/secboot readback on openhw-esp32s31 (BLOCKED-fixture: no esp32s31 Arduino target in core 3.3.10, no IDF6.1 FIXEDBIN secread fixture)', async () => {});
});

test.describe('sweep-c2 crypto KAT CAM/P4/H2', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'C2CRYPTO'); });

  for (const chip of pick(CRYPTO_CHIPS)) {
    test(`mbedTLS SHA-256 + AES-128 + CRC32 known answers on ${chip.type}`, async ({ page }) => {
      test.skip(!onlyOk('crypto'), 'SWEEP_ONLY filter');
      test.skip(Boolean(chip.skip), chip.skip || '');
      const { all } = await runSketch(page, `C2CRYPTO-${chip.key}`, {
        components: [{ id: 'board1', type: chip.type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code: CRYPTO_CODE,
      }, { needle: 'CRYPTO_DONE', forMs: 180000 });
      console.log(`C2CRYPTO-${chip.key} SERIAL`, all.slice(0, 900));
      expect(all.toLowerCase()).toContain('esp_sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
      expect(all.toLowerCase()).toContain('esp_aes128:69c4e0d86a7b0430d8cdb78070b4c55a');
      expect(all.toUpperCase()).toContain('ESP_CRC32:CBF43926');
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log(`C2CRYPTO-${chip.key} FQBN`, JSON.stringify({ fqbn: probe?.fqbn }));
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1200);
    });
  }
  // RSA: same rationale as esp32-crypto-chips.spec.js — not exercised by
  // these cells (exact KATs here are SHA-256/AES-128/CRC32 only).
});

test.describe('sweep-c2 sleep C5/P4/H2 (light+deep timer wake)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'C2SLEEP'); });

  for (const chip of pick(SLEEP_CHIPS)) {
    test(`light then deep timer sleep on ${chip.type}`, async ({ page }) => {
      test.skip(!onlyOk('sleep'), 'SWEEP_ONLY filter');
      test.skip(Boolean(chip.skip), chip.skip || '');
      const { all } = await runSketch(page, `C2SLEEP-${chip.key}`, {
        components: [{ id: 'board1', type: chip.type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code: SLEEP_CODE,
      }, { needle: 'SLEEP_WOKE', forMs: 180000 });
      console.log(`C2SLEEP-${chip.key} SERIAL`, all.slice(0, 900));
      // Light sleep woke in the same boot (no reset): LIGHT_DONE prints
      // after SLEEP_LIGHT_WOKE with timer cause 4.
      expect(all).toContain('SLEEP_LIGHT_WOKE cause=4');
      expect(all).toContain('LIGHT_DONE');
      // Deep sleep rebooted: >=2 boots, last boot timer=1 + SLEEP_WOKE.
      const boots = [...all.matchAll(/DEEP_BOOT reason=(\d+) cause=(\d+) timer=(\d)/g)];
      console.log(`C2SLEEP-${chip.key} BOOTS`, JSON.stringify(boots.map((m) => m.slice(0, 4))));
      expect(boots.length).toBeGreaterThanOrEqual(2);
      expect(boots[boots.length - 1][3]).toBe('1');
      expect(all).toContain('SLEEP_WOKE');
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1200);
    });
  }
});

test.describe('sweep-c2 PSRAM C5/P4', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'C2PSRAM'); });

  for (const chip of pick(PSRAM_CHIPS)) {
    test(`PSRAM=enabled pattern write/readback on ${chip.type}`, async ({ page }) => {
      test.skip(!onlyOk('psram'), 'SWEEP_ONLY filter');
      test.skip(Boolean(chip.skip), chip.skip || '');
      const { all } = await runSketch(page, `C2PSRAM-${chip.key}`, {
        components: [{ id: 'board1', type: chip.type, attrs: chip.attrs, x: 100, y: 100 }],
        wires: [],
        code: PSRAM_CODE,
      }, { needle: 'PSRAM_DONE', forMs: 90000 });
      console.log(`C2PSRAM-${chip.key} SERIAL`, all.slice(0, 900));
      expect(all).toContain('FOUND1=1');
      const size = all.match(/PSRAM_SIZE=(\d+)/);
      console.log(`C2PSRAM-${chip.key} SIZE`, size && size[1]);
      expect(size).toBeTruthy();
      expect(Number(size[1])).toBeGreaterThan(0);
      expect(all).toContain('PSRAM_BAD:0');
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log(`C2PSRAM-${chip.key} FQBN`, JSON.stringify({ fqbn: probe?.fqbn }));
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1200);
    });
  }

  // H2: boards.txt (arduino-esp32 3.3.10) has no esp32h2 PSRAM menu —
  // local compile with PSRAM=enabled fails "invalid option 'PSRAM'".
  // IDF v5.5.4 esp32h2 soc_caps.h carries no PSRAM caps either.
  test.skip('PSRAM on openhw-esp32h2 (BLOCKED-silicon: no PSRAM menu/caps for esp32h2 in core 3.3.10 / IDF v5.5.4)', async () => {});
});

test.describe('sweep-c2 LP/ULP remainders', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => { await setupPage(page, 'C2ULP'); });

  // CAM board = classic silicon; reuses sweep-system's classic ULP FSM
  // FIXEDBIN image (their SC cell is esp32-ulp-lp.spec.js on
  // agent/sweep-system; this cell only changes the board type).
  test('classic ULP FSM wakes HP from deep sleep on openhw-esp32-cam (image reuse)', async ({ page }) => {
    test.skip(!onlyOk('ulp'), 'SWEEP_ONLY filter');
    test.skip(Boolean(CHIP_ONLY) && CHIP_ONLY !== 'cam' && CHIP_ONLY !== 'ulp-cam', 'SWEEP_CHIP filter');
    const { verdict, all, snap } = await runSketch(page, 'C2ULP-cam', {
      components: [{
        id: 'board1', type: 'openhw-esp32-cam', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32-ulp-adc-flash.bin' },
      }],
      wires: [],
      code: '// fixed IDF ulp_adc firmware (FIXEDBIN, sweep-system image)',
    }, { needle: 'Deep sleep wakeup', forMs: 240000 });
    const tail = String(snap?.serialText || '');
    console.log('C2ULP-cam TAIL', tail.slice(-800));
    expect(all).toContain('Not ULP wakeup');
    expect(tail).toContain('Entering deep sleep');
    expect(tail).toContain('Deep sleep wakeup');
    expect([...tail.matchAll(/Deep sleep wakeup/g)].length).toBeGreaterThanOrEqual(2);
    expect(tail).toMatch(/ULP did \d+ measurements since last reset/);
    expect(tail).toContain('was below threshold');
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  });

  // S3 ULP-RISC-V: new FIXEDBIN from stock IDF v5.5.4 ulp_riscv/gpio
  // (see public/firmware/esp32s3-ulp-gpio-NOTICE.txt — native Node-boot
  // proven on pin b06d3b65 before this cell). First-boot scope only:
  // guest loads ULP program, prints init line, enters deep sleep. The
  // GPIO0-change wake cycle is not driven here and not claimed.
  test('S3 ULP-RISC-V guest loads and enters deep sleep (FIXEDBIN)', async ({ page }) => {
    test.skip(!onlyOk('ulp'), 'SWEEP_ONLY filter');
    test.skip(Boolean(CHIP_ONLY) && CHIP_ONLY !== 's3' && CHIP_ONLY !== 'ulp-s3', 'SWEEP_CHIP filter');
    const { all } = await runSketch(page, 'C2ULP-s3', {
      components: [{
        id: 'board1', type: 'openhw-esp32s3', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32s3-ulp-gpio-flash.bin' },
      }],
      wires: [],
      code: '// fixed IDF ulp_riscv/gpio firmware (FIXEDBIN)',
    }, { needle: 'Entering in deep sleep', forMs: 120000 });
    console.log('C2ULP-s3 SERIAL', all.slice(0, 1200));
    expect(all).toContain('ESP-ROM:esp32s3-');
    expect(all).toContain('Not a ULP-RISC-V wakeup, initializing it!');
    expect(all).toContain('Entering in deep sleep');
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  });

  // C6 LP-core: IDF v5.5.4 lp_core/gpio FIXEDBIN (see
  // public/firmware/esp32c6-lp-gpio-NOTICE.txt — native Node-boot
  // proven on pin b06d3b65 before this cell; the lp_timer_interrupt
  // sibling stalls on the pinned engine, pinpointed in the NOTICE).
  // First-boot scope only, same honesty bound as the S3 cell above.
  test('C6 LP-core guest loads and enters deep sleep (FIXEDBIN)', async ({ page }) => {
    test.skip(!onlyOk('ulp'), 'SWEEP_ONLY filter');
    test.skip(Boolean(CHIP_ONLY) && CHIP_ONLY !== 'c6' && CHIP_ONLY !== 'lp-c6', 'SWEEP_CHIP filter');
    const { all } = await runSketch(page, 'C2ULP-c6', {
      components: [{
        id: 'board1', type: 'openhw-esp32c6', x: 100, y: 100,
        attrs: { firmware: '/firmware/esp32c6-lp-gpio-flash.bin' },
      }],
      wires: [],
      code: '// fixed IDF lp_core/gpio firmware (FIXEDBIN)',
    }, { needle: 'Entering in deep sleep', forMs: 120000 });
    console.log('C2ULP-c6 SERIAL', all.slice(0, 1200));
    expect(all).toContain('ESP-ROM:esp32c6-');
    expect(all).toContain('Not a ULP wakeup, initializing it!');
    expect(all).toContain('Entering in deep sleep');
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  });

  // C6 LP timer-interrupt progression: native probe on pin b06d3b65
  // prints "LP core loaded with firmware and running successfully"
  // then the HP busy-poll on ulp_lp_timer_intr_count never progresses
  // (LP timer -> LP RAM count not delivered) and the task WDT dumps
  // at guest 2627 ms. BLOCKED-engine, do not loosen.
  test.skip('C6 LP timer interrupt count progression (BLOCKED-engine: LP timer intr never increments shared count on pin b06d3b65; HP busy-poll -> task-wdt dump, native probe evidence in esp32c6-lp-gpio-NOTICE.txt)', async () => {});
});

// --- S31 documented blockers (no fixtures; silicon/engine audit) ---
// Engine esp32s31 models the blocks (analog_sensors.rs TOUCH_SENS_BASE
// 0x20816000 / DAC_BASE 0x2081a000; psram_controller.rs MSPI2/3
// APS256XXN; sleep.rs; lcdcam.rs SOC_LCDCAM_CAM_SUPPORTED with CAM DMA
// trigger 0 — so S31 Camera is NOT absent-silicon), but:
//   - esp32s31/firmware/ holds only hello/wifi/mosaico/sdmmc/sdspi/lcd
//     fixtures; public/firmware/ adds gpio/i2c/crypto-etm — no touch,
//     dac-latch, psram, sleep or camera guest image exists anywhere.
//   - Arduino core 3.3.10 has no esp32s31 board target (boards.txt).
//   - FE runner: touch pump pad list covers esp32s3/esp32sc/esp32_cam
//     families only (esp32sc-runner.ts driveEsp32Touch); S31 family
//     gets no host touch drive, and there is no S31 camera board
//     preset/host bridge (camera cells are esp32cam-kind7 / S3).
//   - Building new fixtures needs the IDF v6.1 (fff9895c) sparse
//     checkout, absent locally (recipe in esp32s31-crypto-etm-NOTICE.txt
//     and engine tools/build-s31-fixtures.sh).
test.describe('sweep-c2 S31 missing-fixture blockers', () => {
  test.skip('Touch S31 (BLOCKED-fixture: engine touch-sense modeled, no guest FIXEDBIN, FE touch pump has no esp32s31 family pads)', async () => {});
  test.skip('DAC S31 latch loopback (BLOCKED-fixture: engine LP-DAC modeled, no latch FIXEDBIN; PDMA streaming stays BLOCKED-unsourced)', async () => {});
  test.skip('DAC S31 PDMA streaming (BLOCKED-unsourced per lane brief)', async () => {});
  test.skip('PSRAM S31 (BLOCKED-fixture: engine MSPI PSRAM controller modeled, runner preset psramMb=0, no CONFIG_SPIRAM guest fixture)', async () => {});
  test.skip('Sleep S31 (BLOCKED-fixture: engine sleep.rs modeled, no esp_sleep guest FIXEDBIN)', async () => {});
  test.skip('Camera S31 (BLOCKED-fixture/host-bridge, NOT N/A silicon: LCD_CAM CAM side + DVP modeled engine-side (lcdcam.rs, IDF v6.1 soc_caps SOC_LCDCAM_CAM_SUPPORTED), but no DVP guest fixture and no FE S31 camera preset/bridge)', async () => {});
});
