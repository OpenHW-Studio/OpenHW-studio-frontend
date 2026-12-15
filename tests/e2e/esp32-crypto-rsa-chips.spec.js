import { test, expect } from '@playwright/test';

// RSA known-answer cells for ESP32-S3 / C3 / C6 (sweep-system lane).
// Coverage audit: esp32-crypto-chips.spec.js proves SHA-256/AES-128/CRC32
// per chip and explicitly does not exercise RSA (native engine tests
// only). This file adds the missing browser RSA KAT: textbook RSA
// public-exponent operation through mbedTLS mpi_exp_mod (the guest
// bignum path IDF dispatches to the RSA/MPI accelerator driver where
// configured) — assertions are exact known answers, never the
// dispatch path (same contract as the SHA/AES cells).
// Vectors (computed offline, textbook RSA m^e mod n):
//   small:  65^17 mod 3233 = 2790 (0xae6)
//   medium: 31337^65537 mod 85070591730234730180316676636033775801
//           = 0x188433424160184f9b6fcced445544b0 (128-bit n)
// NB: no helper function — arduino-cli's prototype generation drops
// user-function prototypes in this core (compile-failed probe-verified
// 2026-12-14); both KATs are inlined in setup().
const CODE = [
  '#include "mbedtls/bignum.h"',
  'void setup() {',
  '  Serial.begin(115200); Serial.println("RSA_READY");',
  '  { mbedtls_mpi M, E, N, C; mbedtls_mpi_init(&M); mbedtls_mpi_init(&E); mbedtls_mpi_init(&N); mbedtls_mpi_init(&C);',
  '    int r1 = mbedtls_mpi_read_string(&M, 10, "65");',
  '    int r2 = mbedtls_mpi_read_string(&E, 10, "17");',
  '    int r3 = mbedtls_mpi_read_string(&N, 10, "3233");',
  '    int r4 = mbedtls_mpi_exp_mod(&C, &M, &E, &N, nullptr);',
  '    char buf[160]; size_t olen = 0; int r5 = mbedtls_mpi_write_string(&C, 16, buf, sizeof(buf), &olen);',
  '    Serial.print("ESP_RSA_SMALL:");',
  '    if (r1 || r2 || r3 || r4 || r5) { Serial.print("ERR "); Serial.print(r1); Serial.print(","); Serial.print(r2); Serial.print(","); Serial.print(r3); Serial.print(","); Serial.print(r4); Serial.print(","); Serial.println(r5); } else Serial.println(buf);',
  '    mbedtls_mpi_free(&M); mbedtls_mpi_free(&E); mbedtls_mpi_free(&N); mbedtls_mpi_free(&C); }',
  '  { mbedtls_mpi M, E, N, C; mbedtls_mpi_init(&M); mbedtls_mpi_init(&E); mbedtls_mpi_init(&N); mbedtls_mpi_init(&C);',
  '    int r1 = mbedtls_mpi_read_string(&M, 10, "31337");',
  '    int r2 = mbedtls_mpi_read_string(&E, 10, "65537");',
  '    int r3 = mbedtls_mpi_read_string(&N, 10, "85070591730234730180316676636033775801");',
  '    int r4 = mbedtls_mpi_exp_mod(&C, &M, &E, &N, nullptr);',
  '    char buf[160]; size_t olen = 0; int r5 = mbedtls_mpi_write_string(&C, 16, buf, sizeof(buf), &olen);',
  '    Serial.print("ESP_RSA_MED:");',
  '    if (r1 || r2 || r3 || r4 || r5) { Serial.print("ERR "); Serial.print(r1); Serial.print(","); Serial.print(r2); Serial.print(","); Serial.print(r3); Serial.print(","); Serial.print(r4); Serial.print(","); Serial.println(r5); } else Serial.println(buf);',
  '    mbedtls_mpi_free(&M); mbedtls_mpi_free(&E); mbedtls_mpi_free(&N); mbedtls_mpi_free(&C); }',
  '  Serial.println("RSA_DONE");',
  '}',
  'void loop() { delay(2000); }',
].join('\n');

const CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', fqbn: 'esp32:esp32:esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3', fqbn: 'esp32:esp32:esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6', fqbn: 'esp32:esp32:esp32c6' },
];
const ONLY = process.env.RSA_CHIP_ONLY || '';
const CASES = ONLY ? CHIPS.filter((c) => c.key === ONLY) : CHIPS;

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('RSA_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('RSA_CONSOLE:', t.slice(0, 350));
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

test.describe('esp32 RSA KAT (S3 / C3 / C6)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of CASES) {
    test(`openhw-esp32${chip.key} RSA textbook m^e mod n known answers`, async ({ page }) => {
      const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
        components: [{ id: 'board1', type: chip.type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code: CODE,
      });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, serialNeedle: 'RSA_DONE', telemetryMode: 'detail',
      }));
      console.log('RSA_VERDICT', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 400),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      const all = `${String(snap?.serialText || '')}\n${String(verdict.serial || '')}`;
      console.log('RSA_SERIAL', chip.key, all.slice(0, 800));
      expect(all.toLowerCase()).toContain('esp_rsa_small:0ae6');
      expect(all.toLowerCase()).toContain('esp_rsa_med:188433424160184f9b6fcced445544b0');
      const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
      console.log('RSA_FQBN', chip.key, JSON.stringify({ fqbn: probe?.fqbn }));
      expect(probe?.fqbn).toBe(chip.fqbn);
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1500);
    });
  }
});
