import { test, expect } from '@playwright/test';

// ESP32-C5 mbedTLS known-answer cell, retargeted from
// esp32-crypto-chips.spec.js (virt-3 sketch/assertions reused verbatim:
// SHA-256("abc"), AES-128 ECB FIPS-197, CRC32("123456789") exact
// digests, never the hardware/software dispatch path). Only the board
// type (openhw-esp32c5), FQBN (esp32:esp32:esp32c5) and log prefixes
// change. Board registration: boards-registry.ts family esp32c5
// (esp32sc-runner.ts CHIP_CONFIG esp32c5, 240 MHz, ROM asset
// public/firmware/esp32c5_rev0_rom.elf, sha256 34141e69...).
// RSA is not exercised here (same rationale as esp32-crypto-chips).
const CODE = [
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

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C5CRYPTO_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('C5CRYPTO_CONSOLE:', t.slice(0, 350));
  });
  page.on('response', (r) => {
    if (/compile/.test(r.url())) console.log('C5CRYPTO_HTTP', r.status(), r.url().slice(0, 160));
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

test.describe('esp32c5 crypto KAT (SHA-256 / AES-128 / CRC32)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  // BLOCKED-engine-boot, kept as a named skip (esp32sim-chips.spec.js
  // C5 pattern: the wired GPIO cell there is test.skip on the same gap,
  // and the boot cell at :774 asserts the absence honestly — never
  // weakened into a pass). Boot probe on pinned bridge a4f5f315
  // (2026-12-14, backend compile fqbn esp32:esp32:esp32c5, boot cell
  // pass=true) printed only the mask-ROM stage, verbatim:
  //   ESP-ROM:esp32c5-20240329
  //   Build:Mar 29 2024
  //   rst:0x1 (POWERON),boot:0x0 (USB_BOOT)
  //   wait usb download
  // (repeated once) — BOOT_C5/CRYPTO_READY never appear because the C5
  // boot-mode source is not modelled in the pinned engine (see
  // boards-registry esp32c5 limit 'no-flash-boot'). Un-skip when the
  // engine models C5 boot mode, the bridge is repinned, and the chips
  // boot cell asserts BOOT_C5 — then the exact KAT asserts below stand
  // as-is; do not loosen them.
  test.skip('openhw-esp32c5 mbedTLS SHA-256 + AES-128 + CRC32 known answers (BLOCKED: engine C5 boot-mode gap, ROM stops at USB_BOOT)', async ({ page }) => {
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [{ id: 'board1', type: 'openhw-esp32c5', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code: CODE,
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 30000, serialNeedle: 'CRYPTO_DONE', telemetryMode: 'detail',
    }));
    console.log('C5CRYPTO_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-300),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // verdict.serial is a capped prefix window; the snapshot tail covers
    // the end of the run. Digests print once in setup(), so check both.
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const all = `${String(snap?.serialText || '')}\n${String(verdict.serial || '')}`;
    console.log('C5CRYPTO_SERIAL', all.slice(0, 1200));
    expect(all.toLowerCase()).toContain('esp_sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(all.toLowerCase()).toContain('esp_aes128:69c4e0d86a7b0430d8cdb78070b4c55a');
    expect(all.toUpperCase()).toContain('ESP_CRC32:CBF43926');
    const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
    console.log('C5CRYPTO_FQBN', JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
    expect(probe?.fqbn).toBe('esp32:esp32:esp32c5');
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });
});
