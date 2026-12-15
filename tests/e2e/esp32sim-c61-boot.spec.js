import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 board registration + ROM boot cell (prep authored 2026-12-15).
//
// ENV GATE — C61BOOT_ONLY=1 is REQUIRED to run anything here:
//   C61BOOT_ONLY=1 npx playwright test tests/e2e/esp32sim-c61-boot.spec.js --workers=1
// Construct needs a bridge pin whose wasm factory has a C61 arm.
//
// LIVE EVIDENCE (2026-12-15, pin 3887ce52 = repin-15, engine 3746b05c):
//   Factory arms verified in-tree (engine 3746b05c "C61+H21 factory arms")
//   and in the pin wasm by Node probe before this run:
//   esp32sim_new_bridge('esp32c61') non-null cpuHz=160000000 and
//   esp32sim_new('esp32c61') non-null @160MHz ('c61' shorthand identical;
//   esp32c6 control also fine), no error logs. Tests 1+3 are therefore
//   UN-SKIPPED (they were skip-converted on pin 58194aba/repin-14, whose
//   wasm factory had no C61 arm — engine 288992b5 touched zero wasm/
//   files; FE routing was already proven correct there via the runner's
//   BLOCKED chip=esp32c61 diagnostic). Never run the boot asserts on
//   90579c2a/58194aba.
//   LIVE PASS 2026-12-15 (pin 3887ce52, own preview :5547, serial
//   --workers=1): 3 passed. Bridge probe: shaOk=true, bridge non-null,
//   cpuHz=160000000, serial = ESP-ROM:esp32c61-eco3-20250228 /
//   Build:Feb 28 2025 / rst:0x1 (POWERON),boot:0x0 (USB_BOOT) / wait usb
//   download. Family cell: behavioral routing on preview (boot rc=0,
//   chip=esp32c61 + same banner). UI construct: verdict pass:true,
//   reasons=[], all four lines in serial + snapshot tail.
//   REPIN-20 STRAP FIX (pin b2bf0d9f, engine f7561a04): GPIO_STRAP at
//   GPIO+0x0 seeded 0xf from pad levels, so the eco3 ROM now decodes
//   boot:0xf SPI_FAST_FLASH_BOOT instead of boot:0x0 USB_BOOT. Native
//   post-fix: `rst:0x1 (POWERON),boot:0xf (SPI_FAST_FLASH_BOOT)` then the
//   ROM loops in SPI_init (no bootloader in flash). Expectations below
//   assert the SPI token + ABSENCE of the USB_BOOT lines; whatever the
//   ROM prints after the token in each cell (probe: no flash loaded;
//   UI: ELF-as-flash FIXEDBIN) is captured verbatim in the logs and NOT
//   asserted beyond that — a post-token fault is reported, never loosened
//   into a pass.
//   LIVE PASS repin-20 (2026-12-15, pin b2bf0d9f, own preview :5547,
//   serial --workers=1): boot spec 3/3 + chips probe 1 passed/6 skipped
//   (C61_ONLY=probe). Every cell's serial = banner / Build / boot:0xf
//   (×2, dual-console reprint) with NO post-token lines (SPI_init loop,
//   silent — also with C6 zigbee flash loaded kind5 rc=0 in the chips
//   strap probe) and USB_BOOT/wait-usb-download absent. The expected
// pin sha is NOT hardcoded here: it is parsed from PINNED_WASM_SHA256 in
// esp32sim-chips.spec.js (the main lane's repin mirror updates that const),
// so this spec follows the repin automatically.
//
// WHAT IS ASSERTED (rev100/eco3 ROM, repin-20 strap fix):
//   ESP-ROM:esp32c61-eco3-20250228
//   Build:Feb 28 2025
//   rst:0x1 (POWERON),boot:0xf (SPI_FAST_FLASH_BOOT)
//   and ABSENCE of `boot:0x0 (USB_BOOT)` / `wait usb download`.
// plus the bridge probe cpuHz=160000000 (esp32c61/src/periph.rs:18).
// Post-token the ROM flash-boots: with no valid C61 bootloader flash it
// loops in SPI_init (native) — no guest app runs in these cells, so —
// unlike C5 — there is still NO guest-sketch/GPIO cell here (nothing
// drives GPIO past the ROM; a GPIO smoke would be fabricated). Board
// registration mirrors C5/S31 shape:
// boards-registry family esp32c61 (BEFORE esp32c6 — 'esp32c61' contains
// 'esp32c6'), runner CHIP_CONFIG esp32c61 (board 'esp32c61', ROM
// /firmware/esp32c61_rev100_rom.elf sha256 c4ee94d3..., flashMb 4 mirror
// C6, adcPins [1,3,4,5] per esp32c61/src/soc.rs:300).
// No BOARD_FQBN.esp32c61: core 3.3.10 boards.txt has the hidden esp32c61 board but no esp32c61-libs tool package ships in any published core (checked thru 4.0.0)
// (boards.txt grep, 2026-12-15), so the UI cell takes the FIXEDBIN
// no-compile path with the firmware attr pointing at the ROM ELF itself —
// the kind-0 ROM load prints the banner; post-fix the SPI_FAST path then
// attempts flash boot against those ELF bytes (following lines captured
// verbatim in logs). That is the documented ROM-only shape, not app boot.

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

const BOOT_ONLY = process.env.C61BOOT_ONLY === '1';
const GATE = 'C61BOOT_ONLY=1 required (strap-fix pin only: repin-20 b2bf0d9f+; pre-repin-20 pins print USB_BOOT, pre-repin-15 have no factory)';
const ROM_LINES = [
  'ESP-ROM:esp32c61-eco3-20250228',
  'Build:Feb 28 2025',
  'rst:0x1 (POWERON),boot:0xf (SPI_FAST_FLASH_BOOT)',
];
const ROM_ABSENT = ['boot:0x0 (USB_BOOT)', 'wait usb download'];

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C61_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('C61_CONSOLE:', t.slice(0, 350));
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

test.describe('esp32sim C61 registration + ROM banner boot (repin-20 pin+)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('pinned bridge constructs esp32c61 machine (esp32sim_new_bridge non-null, cpuHz=160000000) + ROM direct boot serial', async ({ page }) => {
    test.skip(!BOOT_ONLY, GATE);
    // UN-SKIPPED on repin-15 pin 3887ce52 (factory arms in-tree 3746b05c,
    // Node-probed non-null @160MHz — see header). Was skip-converted on
    // pin 58194aba where this probe read bridge:null.
    const r = await page.evaluate(async (sha) => {
      const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
      const d = await crypto.subtle.digest('SHA-256', bytes);
      const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      const { instance } = await WebAssembly.instantiate(bytes, {
        env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
      });
      const w = instance.exports;
      const mem = () => new Uint8Array(w.memory.buffer);
      const withText = (s, f) => {
        const buf = new TextEncoder().encode(s);
        const p = w.esp32sim_alloc(buf.length);
        try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
      };
      const withBytes = (buf, f) => {
        const p = w.esp32sim_alloc(buf.length);
        try { mem().set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
      };
      const out = { shaOk: digest === sha, digest, bridge: null, cpuHz: 0, serial: '' };
      const emu = Number(withText('esp32c61', (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
      out.bridge = emu || null;
      if (!emu) return out;
      out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
      const rom = new Uint8Array(await (await fetch('/firmware/esp32c61_rev100_rom.elf')).arrayBuffer());
      withBytes(rom, (p, n) => w.esp32sim_load(emu, 0, p, n));
      w.esp32sim_boot(emu, 0);
      const dec = new TextDecoder();
      for (let i = 0; i < 60 && !out.serial.includes('SPI_FAST_FLASH_BOOT'); i++) {
        w.esp32sim_run(emu, 1_000_000, Date.now());
        const n = Number(w.esp32sim_out_take(emu)) || 0;
        for (let k = 0; k < n; k++) {
          const kind = Number(w.esp32sim_out_kind(emu, k)) || 0;
          const p = Number(w.esp32sim_out_ptr(emu, k)) || 0;
          const len = Number(w.esp32sim_out_len(emu, k)) || 0;
          if (kind !== 1 || !len) continue;
          try {
            const msg = JSON.parse(dec.decode(new Uint8Array(w.memory.buffer, p, len)));
            if (msg && msg.t === 'serial' && typeof msg.data === 'string') out.serial += msg.data;
          } catch { /* malformed row */ }
        }
      }
      if (typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
      return out;
    }, PINNED_WASM_SHA256);
    console.log('C61_BRIDGE_ROM_PROBE', JSON.stringify({ shaOk: r.shaOk, bridge: r.bridge, cpuHz: r.cpuHz, serial: String(r.serial || '').slice(0, 600) }));
    expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
    expect(r.shaOk).toBe(true);
    expect(r.bridge, 'esp32sim_new_bridge(esp32c61) null — pin predates the C61 factory arms (repin-15 3887ce52 / engine 3746b05c); do not run on 90579c2a/58194aba').toBeTruthy();
    expect(r.cpuHz).toBe(160000000);
    for (const line of ROM_LINES) expect(String(r.serial || '')).toContain(line);
    for (const line of ROM_ABSENT) expect(String(r.serial || '')).not.toContain(line);
  });

  test('family resolution: openhw-esp32c61 routes to esp32c61/esp32sim runner (not esp32c6), esp32c6 unchanged', async ({ page }) => {
    test.skip(!BOOT_ONLY, GATE);
    // Preview-safe: '/src/worker/boards-registry.ts' only resolves on the
    // vite DEV server; a preview dist 404s it (live-run evidence 2026-12-15:
    // "Failed to fetch dynamically imported module:
    // http://localhost:5547/src/worker/boards-registry.ts"). Try the direct
    // registry assert first (dev); on preview fall back to the behavioral
    // routing assert — the Esp32ScRunner must select chip esp32c61 for an
    // openhw-esp32c61 board (BLOCKED-diagnostic chip field on factory-less
    // pins, or the esp32c61 ROM banner once the factory lands). This cell
    // needs NO successful construct, so it also passes on factory-less pins.
    const reg = await page.evaluate(async () => {
      try {
        const br = await import('/src/worker/boards-registry.ts');
        const pick = (t) => {
          const f = br.matchBoardFamily(t);
          return { family: f.family, engine: f.engine, runner: f.runner, railVoltage: f.railVoltage };
        };
        return { via: 'registry', c61: pick('openhw-esp32c61'), c6: pick('openhw-esp32c6') };
      } catch (e) {
        return { via: 'import-failed', error: String(e && e.message || e).slice(0, 160) };
      }
    });
    console.log('C61_FAMILY', JSON.stringify(reg));
    if (reg.via === 'registry') {
      expect(reg.c61).toEqual({ family: 'esp32c61', engine: 'esp32sim', runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3 });
      expect(reg.c6).toEqual({ family: 'esp32c6', engine: 'esp32sim', runner: 'runners/esp32sc-runner.ts', railVoltage: 3.3 });
      return;
    }
    const consoleLines = [];
    const onConsole = (m) => { consoleLines.push(m.text()); };
    page.on('console', onConsole);
    try {
      const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type: 'openhw-esp32c61', attrs: { firmware: '/firmware/esp32c61_rev100_rom.elf' }, x: 100, y: 100 }],
        wires: [],
        code: '// fixed C61 ROM-only boot (FIXEDBIN attr = rev100 ROM elf; routing probe)',
      }));
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 12000 }));
      console.log('C61_FAMILY_BEHAVIORAL', JSON.stringify({
        importError: reg.error, ok: verdict.ok,
        serial: String(verdict.serial || '').slice(0, 300),
        emuLines: consoleLines.filter((l) => /Esp32ScRunner/.test(l)).slice(-3),
      }));
      try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* already stopped */ }
      const routedPinnedFault = consoleLines.some((l) => /BLOCKED emu construct/.test(l) && /"chip":"esp32c61"/.test(l));
      const routedBooted = String(verdict.serial || '').includes('ESP-ROM:esp32c61-eco3-20250228');
      expect(routedPinnedFault || routedBooted,
        'openhw-esp32c61 must route to Esp32ScRunner chip=esp32c61 (BLOCKED diag on factory-less pin, or esp32c61 ROM banner once constructed)').toBe(true);
    } finally {
      page.off('console', onConsole);
    }
  });

  test('openhw-esp32c61 constructs in the simulator and boots rev100 ROM banner to SPI_FAST_FLASH_BOOT', async ({ page }) => {
    test.skip(!BOOT_ONLY, GATE);
    // UN-SKIPPED on repin-15 pin 3887ce52 (factory arms in pin — header).
    // Was skip-converted on pin 58194aba where the runner BLOCKED with
    // both factories null for esp32c61.
    // FIXEDBIN no-compile path (boardLoopPrologue firmware attr): firmware
    // attr = the ROM ELF URL so handleRun skips backend compile (no
    // esp32c61 FQBN exists); the runner's kind-0 ROM load prints the
    // banner, and post-fix the SPI_FAST path attempts flash boot against
    // the ELF-as-flash bytes (following lines logged verbatim).
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'board1', type: 'openhw-esp32c61', attrs: { firmware: '/firmware/esp32c61_rev100_rom.elf' }, x: 100, y: 100 }],
      wires: [],
      code: '// fixed C61 ROM-only boot (FIXEDBIN attr = rev100 ROM elf; SPI_FAST strap)',
    }));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 25000, serialNeedle: 'ESP-ROM:esp32c61-eco3-20250228',
    }));
    console.log('C61_UI_BOOT', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, serial: String(verdict.serial || '').slice(0, 600) }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    try { await page.evaluate(() => window.OpenHWE2E.stop()); } catch { /* already stopped */ }
    const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
    const tail = String(snap?.serialText || '');
    console.log('C61_UI_TAIL', JSON.stringify({ tail: tail.slice(-500) }));
    for (const line of ROM_LINES) {
      expect(String(verdict.serial || '')).toContain(line);
      expect(tail).toContain(line);
    }
    for (const line of ROM_ABSENT) {
      expect(String(verdict.serial || '')).not.toContain(line);
      expect(tail).not.toContain(line);
    }
  });
});
