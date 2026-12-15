import { test, expect } from '@playwright/test';
import fs from 'node:fs';

// LP-core cells for the C5 / P4 LP/ULP matrix rows (S3/C6/classic already
// green: esp32s3-ulp-gpio + esp32c6-lp-gpio FIXEDBINs in
// esp32-sweepc2.spec.js, esp32-ulp-lp.spec.js). Pin 5bf4cf95 carries the
// engine side (C5 LP complete, P4 LP pump bdce2e91 in-pin, S31 LP tests
// engine-side) — the blocker here is the GUEST, not the engine, and this
// file must not pretend otherwise.
//
// Compile-path audit (2026-12-15, re-probed this lane via the REAL
// backend API POST /api/compile/async, HTTP 400 both):

//   - Backend compile is a thin `arduino-cli compile --fqbn` passthrough
//     (openhw-studio-backend compileController.js) over the installed
//     arduino-esp32 core 3.3.10 (~/.arduino15/packages/esp32). The FQBNs
//     exist (esp32:esp32:esp32c5; esp32:esp32:esp32p4:FlashSize=2M,
//     PartitionScheme=minimal) and ordinary sketches compile/boot on them
//     (esp32sim-chips.spec.js C5/P4 cells) — but NO LP-core support ships
//     for either chip: the esp32c5-libs / esp32p4-libs 3.3.10 trees have
//     no ulp include dir at all (`find ... -iname '*ulp*'` empty for
//     esp32c6/esp32c5/esp32p4; only classic esp32/s3 carry ulp_fsm), and
//     the core's only ULP example is the classic-FSM
//     DeepSleep/SmoothBlink_ULP_Code.ino (#include "esp32/ulp.h").
//   - Probe (sketch = IDF lp_core/lp_timer_interrupt shape:
//     #include "ulp_lp_core.h" + _binary_lp_core_main_bin_start/end +
//     ulp_lp_timer_intr_count), backend async API verbatim:
//       esp32c5:  HTTP 400 "sketch_....ino:2:10: fatal error: ulp_lp_core.h: No such file or directory"
//       esp32p4:  HTTP 400 "sketch_....ino:2:10: fatal error: ulp_lp_core.h: No such file or directory"
//     (same rc=1 lines via local arduino-cli earlier today.) An LP guest
//     additionally needs the IDF CMake ULPs build embedding (compiled LP
//     binary as _binary_lp_core_main_bin_* + generated lp_core_main.h),
//     which a single-sketch arduino-cli compile cannot produce. The IDF
//     examples DO support these chips (esp-idf-v5.5.4
//     examples/system/ulp/lp_core/{gpio,lp_timer_interrupt} README:
//     "Supported Targets ESP32-C5 | ESP32-C6 | ESP32-P4") — but building
//     them is the FIXEDBIN route, and the fixture search this lane found
//     NO C5/P4/S31 LP FIXEDBIN in-tree: public/firmware carries only
//     esp32c6-lp-gpio + esp32s3-ulp-gpio + classic esp32-ulp-adc; engine
//     esp32c5/esp32p4/esp32s31 firmware dirs hold no lp bins and
//     tools/build-*-fixtures*.sh mention no lp/ulp (engine LP proof is
//     hand-encoded register sequences in esp32*/tests/lp_core.rs through
//     a real Machine bus — native-only, no guest image to boot).
//   - Host-seam alternative checked and ABSENT: pinned wasm (5bf4cf95)
//     exports 169 symbols, ZERO matching /lp|ulp/i — no bridge API can
//     load LP RAM or read shared RAM host-side, so no honest host-seam
//     LP cell exists either. Do not fabricate one via host pokes.
//   - S31: no FQBN at all — boards.txt has zero esp32s31 entries in core
//     3.3.10 and BOARD_FQBN intentionally omits esp32s31
//     (simulatorConstants.js). FIXEDBIN-only, like its other cells.
//
// Un-skip condition (either chip): an IDF-built lp_core FIXEDBIN for
// that chip is committed under public/firmware/ with a NOTICE (the C6
// recipe), OR arduino-esp32 ships lp_core headers/libs for the chip so
// the backend sketch above compiles. The live bodies below already
// assert the lp_timer_interrupt contract at full strength — do not
// loosen them when un-skipping; flip only the skipReason to ''.
//
// Env: LP_ONLY=c5|p4

const ONLY = process.env.LP_ONLY || '';

const SKIP_C5 = 'BLOCKED-compile-path: no LP guest for esp32c5 — arduino-esp32 3.3.10 esp32c5-libs ships no ulp/lp_core headers; backend POST /api/compile/async probe (2026-12-15, pin 5bf4cf95 era) fails HTTP 400 verbatim "fatal error: ulp_lp_core.h: No such file or directory" (esp32:esp32:esp32c5); no esp32c5 LP FIXEDBIN in-tree and pinned wasm exports zero lp/ulp bridge symbols (engine LP complete, guest absent). Un-skip when an IDF lp_core FIXEDBIN for esp32c5 is committed (mirror esp32c6-lp-gpio) or the core ships lp_core libs.';
const SKIP_P4 = 'BLOCKED-compile-path: no LP guest for esp32p4 — arduino-esp32 3.3.10 esp32p4-libs ships no ulp/lp_core headers; backend POST /api/compile/async probe (2026-12-15, pin 5bf4cf95 era) fails HTTP 400 verbatim "fatal error: ulp_lp_core.h: No such file or directory" (esp32:esp32:esp32p4:FlashSize=2M,PartitionScheme=minimal); no esp32p4 LP FIXEDBIN in-tree and pinned wasm exports zero lp/ulp bridge symbols (engine LP pump bdce2e91 in pin, guest absent). Un-skip when an IDF lp_core FIXEDBIN for esp32p4 is committed (mirror esp32c6-lp-gpio) or the core ships lp_core libs.';

const LP_CHIPS = [
  { key: 'c5', type: 'openhw-esp32c5', romBanner: 'ESP-ROM:esp32c5-eco2-20250121', skipReason: SKIP_C5 },
  { key: 'p4', type: 'openhw-esp32p4', romBanner: 'ESP-ROM:esp32p4-20230811', skipReason: SKIP_P4 },
];

// IDF lp_core/lp_timer_interrupt HP sketch shape, for the day the guest
// exists (FIXEDBIN app or a core that can embed the LP binary): load +
// run the LP program, print the loaded banner, then read back the
// shared-RAM interrupt counter the LP timer increments.
const LP_TIMER_CODE = [
  '#include "ulp_lp_core.h"',
  'extern const uint8_t lp_core_main_bin_start[] asm("_binary_lp_core_main_bin_start");',
  'extern const uint8_t lp_core_main_bin_end[] asm("_binary_lp_core_main_bin_end");',
  'void setup(){Serial.begin(115200);delay(200);',
  'ulp_lp_core_load_binary(lp_core_main_bin_start,(size_t)(lp_core_main_bin_end-lp_core_main_bin_start));',
  'ulp_lp_core_run(nullptr);delay(100);',
  'Serial.println("LP core loaded with firmware and running successfully");}',
  'void loop(){uint32_t n=ulp_lp_timer_intr_count;Serial.print("Interrupt count: ");Serial.println((unsigned long)n);delay(500);}',
].join('\n');

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('LP_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

test.describe('esp32sim LP core (C5 / P4)', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of LP_CHIPS) {
    test(`${chip.type} LP timer counter increments (lp_timer_interrupt guest)`, async ({ page }) => {
      test.skip(Boolean(ONLY) && ONLY !== chip.key, 'LP_ONLY filter');
      test.skip(Boolean(chip.skipReason), chip.skipReason);
      const setup = await page.evaluate(({ type, code }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type, attrs: {}, x: 100, y: 100 }],
        wires: [],
        code,
      }), { type: chip.type, code: LP_TIMER_CODE });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 180000, serialNeedle: 'Interrupt count:', telemetryMode: 'detail',
      }));
      console.log('LP_VERDICT', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 400),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      const tail = String(snap?.serialText || '');
      dumpSerial(`lp-${chip.key}-serial.txt`, `${tail}\n${String(verdict.serial || '')}`);
      console.log('LP_TAIL', chip.key, tail.slice(-800));
      // verdict.serial is a capped prefix window; the counter readbacks
      // (and the tail) live in snapshot()'s trailing window, so assert
      // over the combined stream like esp32-ulp-lp.spec.js.
      const all = `${String(verdict.serial || '')}\n${tail}`;
      expect(all).toContain(chip.romBanner);
      expect(all).toContain('LP core loaded with firmware and running successfully');
      const counts = [...all.matchAll(/Interrupt count:\s*(\d+)/g)].map((m) => Number(m[1]));
      console.log('LP_COUNTS', chip.key, JSON.stringify(counts.slice(0, 20)));
      expect(counts.length).toBeGreaterThanOrEqual(3);
      for (let i = 1; i < counts.length; i++) {
        expect(counts[i]).toBeGreaterThan(counts[i - 1]);
      }
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1200);
    });
  }

  test.skip('ESP32-S31 LP core (BLOCKED-no-FQBN: arduino-esp32 core 3.3.10 has no esp32s31 board — boards.txt zero esp32s31 entries, BOARD_FQBN intentionally omits it; backend sketch compile unavailable and no S31 LP FIXEDBIN in-tree)', async () => {});
});
