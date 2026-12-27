import { test, expect } from '@playwright/test';

// Host-temperature seam cells for the remaining esp32sim chips (C3/C6/C5/
// S31/P4/H2), mirroring esp32sim-temp.spec.js (esp32/s3/sc/cam): the board
// attr tempC=37.5 is driven by the runner (esp32sc-runner.ts driveEsp32Temp,
// ~3402: millidegrees into esp32sim_bridge_temp_set, bridgeLive-gated,
// change-deduped, applied at construct ~4123 and kept current per tick) into
// the engine TSENS model, and the guest reads it back through the Arduino
// core API temperatureRead().
//
// Engine conversion (all six chips share it in the pinned wasm): the host
// seam stores degrees C and each TSENS model inverts the IDF guest
// conversion at DAC offset 0 — raw8 = round((T + 20.52) / 0.4386), guest
// degree = 0.4386*raw8 - 20.52 — so 37.5 C lands at raw8 132 and the guest
// reads 37.x C, asserted here to +/-1.0 C (the same bound the engine tests
// assert). Sources (engine tree at repin-6 source 90529af7):
//   wasm/src/host_bridge.rs:1851 (esp32sim_bridge_temp_set: 0 accepted /
//     -1 refused) and its test :4080-4196 (every chip: 37.5 C -> raw8 132,
//     guest degree 37, temp_set rc 0 for C3/C6/C5/H2/S31/P4).
//   C3 esp32c3/src/soc.rs:373-380 (APB TSENS 0x60040058, hal/esp32c3
//     temperature_sensor_ll.h:33-35 triple).
//   C6 esp32c6/src/soc.rs:382-389 (APB TSENS 0x6000e058, hal/esp32c6 :37-39).
//   C5 esp32c5/src/soc.rs:453-460 (APB TSENS 0x6000e058, hal/esp32c5 :37-39).
//   H2 esp32h2/src/soc.rs:305-312 (APB TSENS 0x6000e058, hal/esp32h2 :36-38).
//   P4 esp32p4/src/soc.rs:495-503 + periph.rs:627 (LP_TSENS 0x5012f000,
//     hal/esp32p4 temperature_sensor_ll.h:38-40 triple).
//   S31 esp32s31/src/analog_sensors.rs:538-547,574-576 (LP TSENS 0x20818000;
//     same 0.4386/27.88/20.52 triple assumed from the IDF v5.5.4 LL headers
//     of the sibling chips — re-verify against S31 IDF headers when
//     available; engine test there asserts 75 C -> raw8 218 -> guest 75).
//
// Per-chip feature detection FIRST (in-page): instantiate the pinned wasm,
// construct that chip's bridge machine via esp32sim_new_bridge(board), and
// require esp32sim_bridge_temp_set(emu, 37500) === 0. A missing export, a
// null bridge, or a refused seam skips that chip with reason instead of
// failing on the stub value — never a fake pass. The served wasm sha256 is
// also asserted against the pin in the same probe.
//
// S31 guest cell: SKIPPED by construction. There is no Arduino compile path
// for esp32s31 (no BOARD_FQBN entry; arduino-esp32 core 3.3.10 has no
// esp32s31 board — boards-registry.ts 'no-arduino-compile', and
// simulatorConstants.js BOARD_FQBN comment), boot is FIXEDBIN-only, and no
// committed S31 flash image prints a temperatureRead() value. The in-page
// bridge seam probe above is the S31 evidence on this pin; the guest cell
// un-skips when an S31 Arduino FQBN or a committed S31 temp FIXEDBIN image
// exists.
//
// Run windows mirror the proven boot cells in esp32sim-chips.spec.js
// (C3/C6 matrix boots, C5 banner boot, P4/H2 Arduino boots).
// Filter: TEMPCHIPS_ONLY=c3 (comma list allowed, e.g. c3,c6).

const PINNED_WASM_SHA256 = 'bfc7817eda7d21e665bd55c69b2d7704487c4bc1b5ff8a05afa0b75e39e0c70e';

const CODE = [
  '#include <Arduino.h>',
  'void setup(){',
  '  Serial.begin(115200);',
  '  delay(200);',
  '  Serial.println("TEMP_READY");',
  '}',
  'void loop(){',
  '  Serial.print("TEMP_C:");',
  '  Serial.println(temperatureRead(), 1);',
  '  delay(500);',
  '}',
].join('\n') + '\n';

const HOST_C = 37.5;
const CELLS = [
  { key: 'c3', type: 'openhw-esp32c3', board: 'esp32c3', flashMb: 4, runMs: 60000, tol: 1.0 },
  { key: 'c6', type: 'openhw-esp32c6', board: 'esp32c6', flashMb: 4, runMs: 60000, tol: 1.0 },
  { key: 'c5', type: 'openhw-esp32c5', board: 'esp32c5', flashMb: 4, runMs: 90000, tol: 1.0 },
  { key: 's31', type: 'openhw-esp32s31', board: 'esp32s31', flashMb: 2, runMs: 60000, tol: 1.0, arduino: false },
  { key: 'p4', type: 'openhw-esp32p4', board: 'esp32p4', flashMb: 2, runMs: 120000, tol: 1.0 },
  { key: 'h2', type: 'openhw-esp32h2', board: 'esp32h2', flashMb: 4, runMs: 120000, tol: 1.0 },
];
const ONLY = (process.env.TEMPCHIPS_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const CASES = ONLY.length ? CELLS.filter((c) => ONLY.includes(c.key)) : CELLS;

for (const cell of CASES) {
  test.describe(`host temperature seam (${cell.key})`, () => {
    test.setTimeout(300000);
    test.beforeEach(async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
    });

    test(`${cell.type} temperatureRead() tracks board tempC=37.5`, async ({ page }) => {
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
      });
      page.on('pageerror', (e) => console.log('TEMPCHIPS_PAGEERROR:', String(e.message || e).slice(0, 300)));
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      // Per-chip feature detection: pinned-wasm sha + bridge construction +
      // esp32sim_bridge_temp_set(37500) rc for THIS chip's board arg.
      const probe = await page.evaluate(async ({ board, flashMb, millidegrees }) => {
        const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
        const d = await crypto.subtle.digest('SHA-256', bytes);
        const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
        const { instance } = await WebAssembly.instantiate(bytes, {
          env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
        });
        const w = instance.exports;
        const out = { digest, hasExport: typeof w.esp32sim_bridge_temp_set === 'function', bridge: null, cpuHz: 0, tempRc: null };
        if (!out.hasExport) return out;
        const mem = () => new Uint8Array(w.memory.buffer);
        const buf = new TextEncoder().encode(board);
        const p = w.esp32sim_alloc(buf.length);
        let emu = 0;
        try {
          mem().set(buf, p);
          emu = Number(w.esp32sim_new_bridge(p, buf.length, flashMb, 0)) || 0;
        } finally { w.esp32sim_free(p, buf.length); }
        out.bridge = emu || null;
        if (emu) {
          out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
          out.tempRc = Number(w.esp32sim_bridge_temp_set(emu, millidegrees));
          if (typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
        }
        return out;
      }, { board: cell.board, flashMb: cell.flashMb, millidegrees: Math.round(HOST_C * 1000) });
      console.log(`TEMPCHIPS-${cell.key} seam probe:`, JSON.stringify(probe));
      expect(probe.digest).toBe(PINNED_WASM_SHA256);
      test.skip(!probe.hasExport || !probe.bridge || probe.tempRc !== 0,
        `pinned wasm seam missing/misbehaving for ${cell.board}: hasExport=${probe.hasExport} bridge=${probe.bridge} tempRc=${probe.tempRc} — guest cell not run (no fake pass)`);
      test.skip(cell.arduino === false,
        'openhw-esp32s31 has no Arduino compile path (no BOARD_FQBN; arduino-esp32 3.3.10 has no esp32s31 board) and no committed S31 FIXEDBIN image prints temperatureRead() — bridge seam probe above is the S31 evidence; guest cell un-skips when an S31 Arduino FQBN or temp FIXEDBIN exists');
      await page.waitForTimeout(2000);
      const setup = await page.evaluate(({ code, type, hostC }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type, attrs: { tempC: String(hostC) }, x: 100, y: 100 }],
        wires: [],
        code,
      }), { code: CODE, type: cell.type, hostC: HOST_C });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate((runMs) => window.OpenHWE2E.run({
        forMs: runMs, selectTelemetry: [], serialNeedle: 'TEMP_C:', telemetryMode: 'detail',
      }), cell.runMs);
      expect(verdict.ok).toBe(true);
      console.log(`TEMPCHIPS-${cell.key} verdict:`, JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
      console.log(`TEMPCHIPS-${cell.key} serial:`, (verdict.serial || '').slice(0, 600));
      const snapTail = await page.evaluate(() => {
        try { return String(window.OpenHWE2E.snapshot()?.serialText || ''); } catch { return ''; }
      }).catch(() => '');
      const serial = (verdict.serial || '') + '\n' + snapTail;
      const vals = [...serial.matchAll(/TEMP_C:(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
      console.log(`TEMPCHIPS-${cell.key} values:`, JSON.stringify(vals.slice(0, 12)));
      expect(vals.length).toBeGreaterThan(0);
      expect(vals.some((v) => Math.abs(v - HOST_C) <= cell.tol)).toBe(true);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  });
}
