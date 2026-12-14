import { test, expect } from '@playwright/test';

// AES/SHA known-answer cells for ESP32-S3 / C3 / C6 (FEATURES.md security
// row, per-chip ⏳). Same sketch family as the classic esp32-hash-crc cell
// (mbedTLS SHA-256 + software CRC32, known vectors), extended with an
// mbedTLS AES-128 ECB FIPS-197 known-answer vector, retargeted per chip by
// board type (openhw-esp32s3 / -c3 / -c6 route through the esp32sc runner
// to their FQBNs, proven in esp32sim-chips.spec.js). Whether mbedTLS
// dispatches to the hardware AES/SHA accelerators or software fallbacks on
// each chip is whatever the emulated firmware path does — the assertions
// are only the known-answer digests, never the dispatch path. RSA is not
// exercised by this cell (native engine RSA tests cover it; the classic
// ✅ precedent is likewise a SHA browser cell) — do not read this file as
// RSA browser evidence.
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

const CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', fqbn: 'esp32:esp32:esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3', fqbn: 'esp32:esp32:esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6', fqbn: 'esp32:esp32:esp32c6' },
];
const ONLY = process.env.CRYPTO_CHIP_ONLY || '';
const CASES = ONLY ? CHIPS.filter((c) => c.key === ONLY) : CHIPS;

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('CRYPTO_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('CRYPTO_CONSOLE:', t.slice(0, 350));
  });
  page.on('response', (r) => {
    if (/compile/.test(r.url())) console.log('CRYPTO_HTTP', r.status(), r.url().slice(0, 160));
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

test.describe('esp32 crypto KAT (S3 / C3 / C6)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of CASES) {
    test(`openhw-esp32${chip.key} mbedTLS SHA-256 + AES-128 + CRC32 known answers`, async ({ page }) => {
      const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
        components: [{ id: 'board1', type: chip.type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code: CODE,
      });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 30000, serialNeedle: 'CRYPTO_DONE', telemetryMode: 'detail',
      }));
      console.log('CRYPTO_VERDICT', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-300),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      // verdict.serial is a capped prefix window; the snapshot tail covers
      // the end of the run. Digests print once in setup(), so check both.
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      const all = `${String(snap?.serialText || '')}\n${String(verdict.serial || '')}`;
      console.log('CRYPTO_SERIAL', chip.key, all.slice(0, 1200));
      expect(all.toLowerCase()).toContain('esp_sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
      expect(all.toLowerCase()).toContain('esp_aes128:69c4e0d86a7b0430d8cdb78070b4c55a');
      expect(all.toUpperCase()).toContain('ESP_CRC32:CBF43926');
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log('CRYPTO_FQBN', chip.key, JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
      expect(probe?.fqbn).toBe(chip.fqbn);
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1500);
    });
  }
});
