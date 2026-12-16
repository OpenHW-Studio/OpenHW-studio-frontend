import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// LP-core cells for the C5 / P4 LP/ULP matrix rows (S3/C6/classic already
// green: esp32s3-ulp-gpio + esp32c6-lp-gpio FIXEDBINs in
// esp32-sweepc2.spec.js, esp32-ulp-lp.spec.js). FE pin: 1b9ae4e5
// (repin-25, engine fe928495 LP start fix).
//
// Browser LIVE PASS (2026-12-16, pin 1b9ae4e5, LP_ONLY=p4 then =s31,
// 1 passed/2 skipped each, rc=0): P4 (rev300 ROM via p4Board:'rev3') —
// ESP-ROM:esp32p4-eco5-20250430, LP5_BOOT_P4, loaded line, distinct
// Interrupt count 1..18+, LP5_DONE_P4; S31 — ESP-ROM:esp32s31-20251218,
// LP5_BOOT_S31, loaded line, distinct counts 1..24+, LP5_DONE_S31.
// The fixture+pin gates below auto-cleared on repin-25 (no spec edit
// needed to go live); they remain as guards against pin regression.
//
// Guest update (2026-12-15, fixtures lane 02404410; engine fix fe928495):
// IDF lp_core lp_timer_interrupt FIXEDBINs exist in-tree for C5/P4/S31
// (public/firmware/esp32{ c5,p4,s31}-lp-fixture.bin + NOTICEs). C5 is
// native-PASS and its cell runs LIVE on the fixture (browser PASS at
// e8f0efc5). P4/S31 were boot-blocked (LP timer never incremented the
// shared count); engine fe928495 fixed the LP start path — native boots
// now reach the loaded line + Interrupt count 1..6 + LP5_DONE_P4/S31,
// 0 exceptions (browser-proven 2026-12-16, see header). Their cells
// are gated on (a) fixture presence and (b) the chips-spec
// PINNED_WASM_SHA256 NOT being a pre-fix pin (denylist below). P4
// additionally requires p4Board:'rev3' (fixture is a rev>=3.1 image:
// rev0 ROM faults its bootloader; rev300 ECO5 ROM boots it).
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
//   - Host-seam alternative checked and ABSENT: pinned wasm (re-probed
//     on e8f0efc5) exports 169 symbols, ZERO matching /lp|ulp/i — no
//     bridge API can load LP RAM or read shared RAM host-side, so no
//     honest host-seam LP cell exists either. Do not fabricate one via
//     host pokes. (Sketch route above is now moot for C5/P4: the
//     FIXEDBIN fixtures are the guest path.)
//   - S31: no FQBN at all — boards.txt has zero esp32s31 entries in core
//     3.3.10 and BOARD_FQBN intentionally omits esp32s31
//     (simulatorConstants.js). FIXEDBIN-only, like its other cells.
//
// Un-skip conditions: C5 gates on its committed FIXEDBIN's presence
// (fs check below; live when present). P4/S31 un-skip when the engine
// LP-timer guest path increments ulp_lp_timer_intr_count on their
// fixtures (native counts >0, engine fe928495) AND the chips PINNED pin
// is post-fix (denylist below; repin-25 un-gates with no spec edit).
// The live bodies assert the lp_timer_interrupt contract at full
// strength — do not loosen them (>=3 DISTINCT increasing readbacks).
//
// Env: LP_ONLY=c5|p4|s31

const ONLY = process.env.LP_ONLY || '';

const fixturePath = (name) => fileURLToPath(new URL(`../../public/firmware/${name}`, import.meta.url));
const C5_FIXTURE = 'esp32c5-lp-fixture.bin';
const C5_FIXTURE_OK = fs.existsSync(fixturePath(C5_FIXTURE));
const SKIP_C5 = C5_FIXTURE_OK ? '' : `BLOCKED-fixture: ${C5_FIXTURE} missing from public/firmware (IDF lp_timer_interrupt FIXEDBIN, sha256 4cdcac2e2881ff75b92367193e2908be377d7ae906e6d011d9cc5fa4a6031e25 at commit) — restore it and this cell goes live.`;
// Post-fix pin gate (P4/S31): live-read PINNED_WASM_SHA256 from the
// chips spec; pre-fe928495 pins fault the LP start path, so cells stay
// skipped on them. Denylist = every pin the LP fixtures lane proved
// counts-dead on (native 0-count boots); any other pin goes live.
const LP_PINNED = (() => {
  try {
    const t = fs.readFileSync(new URL('./esp32sim-chips.spec.js', import.meta.url), 'utf8');
    return (t.match(/PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/) || [])[1] || '';
  } catch { return ''; }
})();
const LP_PIN_DENYLIST = ['3887ce52', '34d06c9c', 'e31297db', '2096f870', 'b2bf0d9f', 'fa57dfae', '5bf4cf95', 'e8f0efc5'];
const LP_PIN_OK = !!LP_PINNED && !LP_PIN_DENYLIST.some((p) => LP_PINNED.startsWith(p));
const lpGate = (fixture, sha) => {
  if (!fs.existsSync(fixturePath(fixture))) {
    return `BLOCKED-fixture: ${fixture} missing from public/firmware (IDF lp_timer_interrupt FIXEDBIN, sha256 ${sha} at commit) — restore it and this cell goes live (pin permitting).`;
  }
  if (!LP_PIN_OK) {
    return `BLOCKED-pin: fixture present and native-PASS post-fix (engine fe928495: loaded line + Interrupt count 1..6 + LP5_DONE, 0 exceptions), but chips PINNED_WASM_SHA256=${LP_PINNED.slice(0, 8) || '(unread)'}… is a pre-fix pin (denylist ${LP_PIN_DENYLIST.join('/')}) whose LP start path faults/stalls the guest — repin-25 mirroring fe928495 un-gates this cell with no spec edit.`;
  }
  return '';
};
const SKIP_P4 = lpGate('esp32p4-lp-fixture.bin', '8bc77286207538f9b4602d734573af177b9347cb3ee33d2f6340c20231912a89');
const SKIP_S31 = lpGate('esp32s31-lp-fixture.bin', '59e76da9f3433fc6ff72b42ac3f991a4f538b051fde7f85c506cdbfd771d229c');

const LP_CHIPS = [
  { key: 'c5', type: 'openhw-esp32c5', romBanner: 'ESP-ROM:esp32c5-eco2-20250121', firmware: `/firmware/${C5_FIXTURE}`, bootLine: 'LP5_BOOT_C5', doneLine: 'LP5_DONE_C5', attrs: {}, skipReason: SKIP_C5 },
  { key: 'p4', type: 'openhw-esp32p4', romBanner: 'ESP-ROM:esp32p4-eco5-20250430', firmware: '/firmware/esp32p4-lp-fixture.bin', bootLine: 'LP5_BOOT_P4', doneLine: 'LP5_DONE_P4', attrs: { p4Board: 'rev3' }, skipReason: SKIP_P4 },
  { key: 's31', type: 'openhw-esp32s31', romBanner: 'ESP-ROM:esp32s31-20251218', firmware: '/firmware/esp32s31-lp-fixture.bin', bootLine: 'LP5_BOOT_S31', doneLine: 'LP5_DONE_S31', attrs: {}, skipReason: SKIP_S31 },
];

// Reference HP shape of the fixture guest (IDF lp_core/lp_timer_interrupt,
// adapted: LP5_BOOT_* print, load+run LP binary, banner, each new shared-RAM
// count once, LP5_DONE_* at count 6). The live cell boots the committed
// FIXEDBIN, not this sketch source.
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

test.describe('esp32sim LP core (C5 / P4 / S31)', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of LP_CHIPS) {
    test(`${chip.type} LP timer counter increments (lp_timer_interrupt guest)`, async ({ page }) => {
      test.skip(Boolean(ONLY) && ONLY !== chip.key, 'LP_ONLY filter');
      test.skip(Boolean(chip.skipReason), chip.skipReason);
      const setup = await page.evaluate(({ type, attrs, code }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type, attrs, x: 100, y: 100 }],
        wires: [],
        code,
      }), { type: chip.type, attrs: { ...chip.attrs, firmware: chip.firmware }, code: `// fixed IDF lp_timer_interrupt firmware (FIXEDBIN ${chip.firmware})\n${LP_TIMER_CODE}` });
      expect(setup.ok).toBe(true);
      // forMs is deliberately short (45 s, not minutes): run() sleeps the
      // full window and verdict.serial/snapshot are 4000-char prefix/tail
      // windows — at 180 s the guest's count flood (124+ values, mirror-
      // doubled) pushed LP5_BOOT/loaded/DONE into the gap between the
      // windows (measured 2026-12-15: verdict.pass=true, bootLine absent
      // from both). DONE fires at count 6 (~9 s in), so 45 s keeps the
      // whole stream inside the combined windows with margin. P4/S31
      // fixtures print counts 1..6 then DONE (native), so the same 45 s
      // window is conservative there; adjust only on measured evidence.
      const verdict = await page.evaluate((needle) => window.OpenHWE2E.run({
        forMs: 45000, serialNeedle: needle, telemetryMode: 'detail',
      }), chip.doneLine);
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
      expect(all).toContain(chip.bootLine);
      expect(all).toContain('LP core loaded with firmware and running successfully');
      expect(all).toContain(chip.doneLine);
      const rawCounts = [...all.matchAll(/Interrupt count:\s*(\d+)/g)].map((m) => Number(m[1]));
      // Tick-phase duplicates of the same readback collapse; the assert
      // is >=3 DISTINCT values strictly increasing (never loosened).
      const counts = rawCounts.filter((v, i) => i === 0 || v !== rawCounts[i - 1]);
      console.log('LP_COUNTS', chip.key, JSON.stringify({ raw: rawCounts.slice(0, 24), distinct: counts.slice(0, 24) }));
      expect(counts.length).toBeGreaterThanOrEqual(3);
      for (let i = 1; i < counts.length; i++) {
        expect(counts[i]).toBeGreaterThan(counts[i - 1]);
      }
      await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
      await page.waitForTimeout(1200);
    });
  }

});
