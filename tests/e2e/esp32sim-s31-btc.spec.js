import { test, expect } from '@playwright/test';
import { readFileSync, existsSync } from 'fs';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-S31 Bluetooth Classic (BR/EDR, BTDM mode 2) cell — repin-30
// (pin 696796cd; first proven on repin-29 3dd85acb, FE md 30bbf2f5
// fixture commit). Mirror of
// esp32sim-s31-ble.spec.js (VHCI virtual controller via startBle,
// FIXEDBIN fixture pair, probe + live tests), retargeted to the
// Classic SPP-acceptor fixture:
//
//   public/firmware/esp32s31-btc-fixture.bin      merged flash image
//     (bootloader@0x0 / ptable@0x8000 / app@0x10000, 973296 B,
//     sha256 a3d9ad5b..., NOTICE beside it) — IDF v6.1 pin fff9895c
//     build of engine tools/s31-btc (bt_spp_acceptor shape,
//     CONFIG_BTDM_CTRL_MODE_BR_EDR_ONLY: mode byte 2 =
//     ESP_BT_MODE_CLASSIC_BT, Classic+SPP on, BLE off, VHCI/RAM).
//   public/firmware/esp32s31-btc-symbols.elf      symbol-only ELF
//     (engine tools/make-ble-symbols-elf.py on the same build's app
//     ELF) for the runner's bleElfUrl install. REQUIRED: the runner's
//     only classic-session wiring is startBle() (esp32sc-runner.ts
//     :1166 — same path as BLE; there is no BR/EDR-specific mode attr:
//     the guest's own mode-2 config byte selects the session at
//     esp_bt_controller_enable). Without an ELF it returns silently
//     and the guest boots unhooked. vhci.rs install requires
//     xTaskCreatePinnedToCore + vTaskDelay + the esp_bt_controller_*
//     / esp_vhci_host_* symbols + _bt_controller_bss span (all carry
//     the override buffer home (0x2f080000,512) on S31).
//
// Guest flow (engine tools/s31-btc/main/main.c, tokens verbatim):
// BTC_BOOT -> BTC_NVS -> BTC_CFG_MODE 2 / BTC_CFG_SIZE 192 ->
// BTC_CTRL_INIT err=0x0 -> BTC_CTRL_ENABLE err=0x0 (mode 2) ->
// BTC_VHCI_AVAIL 1 -> BTC_HOST_INIT/ENABLE err=0x0 -> BTC_GAP_CB /
// BTC_SPP_CB_REG err=0x0 -> BTC_SPP_START_CALL err=0x0 ->
// BTC_SPP_STARTED handle=129 sec_id=55 scn=1 (SPP callback) ->
// BTC_SPP_INIT err=0x0 -> BTC_READY -> 2s delay -> BTC_TXPWR
// err=0x0 min=-24 max=18 -> park. The SPP_START_EVT callback also
// runs esp_bt_gap_set_scan_mode, which sends HCI 0x0C3A
// (Write_Current_IAC_LAP) + 0x0C1E (Write_Inquiry_Scan_Activity);
// at engine 90b5b853 those answered status 01 Illegal Command
// (guest-logged, non-fatal). Attempt-3 (opcodes lane) added
// validate-and-ack handlers; repin-29/30 carry them, so this cell
// asserts their ABSENCE as the Classic-opcode proof.
//
// Native proof (engine docs/evidence/s31-btc-fixture/README.md
// attempt 3): --ble boot exit 0 on BTC_SPP_STARTED (t=0.176s emu)
// and on BTC_TXPWR (t=2.175s emu), 21/21 Classic HCI commands
// status 0, 0 exceptions, no Illegal Command lines. TX-power values
// are the closed bt-lib table (guest-side), not engine-modelled.
//
// Env: S31BTC_ONLY=probe|btc (comma list allowed; unset = all).

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();
// Repin-30 pin (696796cd, engine md 2d571062+): repin-29 content
// (budget scaling 45d055ee, S31 JIT gate fix 65bbeebe, EX133 deferral
// + tick fixes, chunk512, DAC PDMA, BT-Classic opcodes 0x0C1E/0x0C3A
// validate-and-ack) plus region-entry realtime batching and the
// Sized has_inline_mem fix. Live asserts
// gate on the chips PINNED const == this sha, parsed live, never
// hardcoded as the expectation in the probe.
const REPIN30_PINNED_SHA256 = '696796cd69a0bf609516efe0b588d7f7c87971a469942856533c39132780434d';
const FW = '/firmware/esp32s31-btc-fixture.bin';
const ELF = '/firmware/esp32s31-btc-symbols.elf';
const FIXTURE_BIN = join(HERE, '..', '..', 'public', 'firmware', 'esp32s31-btc-fixture.bin');
const FIXTURE_ELF = join(HERE, '..', '..', 'public', 'firmware', 'esp32s31-btc-symbols.elf');
const FIXTURE_BIN_SHA256 = 'a3d9ad5bc4fae025b9957abbda39706371b0a42157453e8d1b4589ad454bf5e6';
const FIXTURE_REASON = 'awaiting S31 BT-Classic FIXEDBIN symbols ELF (runner startBle installs the VHCI session only from bleElfUrl/firmwareElf; bin alone boots unhooked); generate with engine tools/make-ble-symbols-elf.py from the s31-btc app ELF (tools/build-s31-btc.sh)';
const PIN_REASON = `BLOCKED-pin: PINNED_WASM_SHA256 is ${PINNED_WASM_SHA256.slice(0, 8)}, repin-30 ${REPIN30_PINNED_SHA256.slice(0, 8)} required (engine repin-30: BT-Classic opcodes + S31 JIT gate; chips PINNED const)`;

const ONLY = (process.env.S31BTC_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const onlyOk = (key) => !ONLY.length || ONLY.includes(key);

// In-page feature detection on the pinned bridge (mirrors s31-ble
// probeBridge): ble_virtual exports present + esp32s31 constructs
// @320MHz + served wasm sha == chips PINNED.
async function probeBridge(page) {
  return page.evaluate(async (pinnedSha) => {
    const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
    const { instance } = await WebAssembly.instantiate(bytes, {
      env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
    });
    const w = instance.exports;
    const names = Object.keys(w);
    const needed = ['esp32sim_ble_virtual', 'esp32sim_ble_virtual_command', 'esp32sim_ble_virtual_take', 'esp32sim_new_bridge'];
    const missing = needed.filter((n) => typeof w[n] !== 'function');
    const withText = (s, f) => {
      const buf = new TextEncoder().encode(s);
      const p = w.esp32sim_alloc(buf.length);
      try { new Uint8Array(w.memory.buffer).set(buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    let emu = 0;
    let cpuHz = 0;
    try {
      emu = Number(withText('esp32s31', (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
      if (emu && typeof w.esp32sim_cpu_hz === 'function') cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
    } catch { emu = 0; }
    if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map((b) => b.toString(16).padStart(2, '0')).join('');
    let reason = '';
    if (missing.length) reason = `pinned bridge missing exports: ${missing.join(',')}`;
    else if (!emu) reason = "esp32sim_new_bridge('esp32s31') returned null on this pin";
    else if (pinnedSha && sha !== pinnedSha) reason = `served sha ${sha.slice(0, 8)} != chips PINNED ${pinnedSha.slice(0, 8)}`;
    return { ok: !missing.length && !!emu && (!pinnedSha || sha === pinnedSha), reason, missing, cpuHz, sha, shaPrefix: sha.slice(0, 8), bleExports: names.filter((n) => n.startsWith('esp32sim_ble')).sort() };
  }, PINNED_WASM_SHA256);
}

test.describe('esp32sim S31 BT-Classic (BR/EDR SPP acceptor FIXEDBIN, VHCI virtual session)', () => {
  test.setTimeout(360000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('S31BTC_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('S31BTC_WORKER:', t.slice(0, 500));
      }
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
  });

  function hostTruth() {
    // Runner host truth for a Classic acceptor is the startBle
    // install line ("Host truth for every install attempt",
    // esp32sc-runner.ts:1182-1188): '[Esp32ScRunner] BLE virtual
    // {"rc":0,"bytes":672,"via":"bleElfUrl",...}'. The separate
    // 'BLE host truth' line (:3140-3146) fires only on an LE
    // 'connected handle=' event — a Classic SPP acceptor never
    // connects, so it is logged when present but not required.
    const line = workerLines.find((l) => l.includes('BLE host truth'));
    if (!line) return null;
    try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
  }

  function installTruth() {
    const line = workerLines.find((l) => l.includes('BLE virtual {'));
    if (!line) return null;
    try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
  }

  test('probe: pinned bridge exposes esp32sim_ble_virtual* and constructs esp32s31 @320MHz (sha == chips PINNED)', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'S31BTC_ONLY filter');
    expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
    const r = await probeBridge(page);
    console.log('S31BTC_PROBE', JSON.stringify(r));
    expect(r.bleExports).toContain('esp32sim_ble_virtual');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_command');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_take');
    expect(r.sha).toBe(PINNED_WASM_SHA256);
    expect(r.ok, r.reason).toBe(true);
    expect(r.cpuHz).toBe(320000000);
  });

  test('Classic SPP acceptor reaches BTC_TXPWR with opcodes 0x0C3A/0x0C1E acked on openhw-esp32s31 (FIXEDBIN fixture)', async ({ page }) => {
    test.skip(!onlyOk('btc'), 'S31BTC_ONLY filter');
    // Gate 1 — repin-30 pin: chips PINNED must be 696796cd (engine
    // e963d90 carries the BT-Classic opcode handlers + S31 JIT gate).
    test.skip(PINNED_WASM_SHA256 !== REPIN30_PINNED_SHA256, PIN_REASON);
    // Gate 2 — FIXEDBIN fixture pair present in-tree (no esp32s31
    // FQBN compile path; never fake a backend compile for S31).
    const haveBin = existsSync(FIXTURE_BIN);
    const haveElf = existsSync(FIXTURE_ELF);
    console.log('S31BTC_GATES', JSON.stringify({
      pinned: PINNED_WASM_SHA256.slice(0, 8),
      pinGateOpen: PINNED_WASM_SHA256 === REPIN30_PINNED_SHA256,
      haveBin, haveElf,
    }));
    test.skip(!haveBin || !haveElf,
      `${FIXTURE_REASON} — missing ${!haveBin ? 'public/firmware/esp32s31-btc-fixture.bin ' : ''}${!haveElf ? 'public/firmware/esp32s31-btc-symbols.elf' : ''} (IDF v6.1 S31 Classic SPP fixture + VHCI symbols ELF)`);
    // Gate 3 — feature probe on the served bridge.
    const probe = await probeBridge(page);
    console.log('S31BTC_PROBE_BEFORE_LIVE', JSON.stringify(probe));
    test.skip(!probe.ok, `S31 BT-Classic unavailable on pinned bridge ${probe.shaPrefix}: ${probe.reason}`);
    expect(probe.sha).toBe(PINNED_WASM_SHA256);
    // Served fixture pair must be the in-tree copies: sha256 over
    // HTTP == sha256 over public/firmware on disk; bin == the
    // committed a3d9ad5b... (973296 B merged image).
    const servedFixture = await page.evaluate(async ([fw, elf]) => {
      const dig = async (url) => {
        const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
        const d = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      };
      return { bin: await dig(fw), elf: await dig(elf) };
    }, [FW, ELF]);
    const diskFixture = {
      bin: createHash('sha256').update(readFileSync(FIXTURE_BIN)).digest('hex'),
      elf: createHash('sha256').update(readFileSync(FIXTURE_ELF)).digest('hex'),
    };
    console.log('S31BTC_FIXTURE_SHA', JSON.stringify({ served: servedFixture, disk: diskFixture }));
    expect(servedFixture.bin).toBe(diskFixture.bin);
    expect(servedFixture.elf).toBe(diskFixture.elf);
    expect(servedFixture.bin).toBe(FIXTURE_BIN_SHA256);
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: {
          firmware: FW, bleElfUrl: ELF, ble: '1', bleConnect: 'connect',
          macAddress: '24:6F:28:15:00:03',
        },
      }],
      wires: [],
      // Fixed IDF v6.1 S31 Classic SPP firmware (FIXEDBIN); the
      // firmware attr above is what actually boots.
      code: '// fixed IDF v6.1 S31 Classic SPP firmware (FIXEDBIN)',
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'BTC_TXPWR', telemetryMode: 'detail',
    }));
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    const serial = snapSerial + String(verdict.serial || '');
    console.log('S31BTC_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: serial.slice(-4000),
    }));
    console.log('S31BTC_LINES', JSON.stringify(serial.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.includes('BTC_'))));
    const truth = hostTruth();
    console.log('S31BTC_HOST', JSON.stringify(truth));
    console.log('S31BTC_BLE_LINES', JSON.stringify(workerLines.filter((l) => /BLE virtual|BLE host truth/.test(l)).slice(-6)));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest tokens verbatim (native attempt-3 proof shape).
    expect(serial).toContain('BTC_CFG_MODE 2');
    expect(serial).toContain('BTC_CTRL_INIT err=0x0');
    expect(serial).toContain('BTC_CTRL_ENABLE err=0x0');
    expect(serial).toContain('BTC_SPP_STARTED handle=129 sec_id=55 scn=1');
    expect(serial).toContain('BTC_READY');
    expect(serial).toContain('BTC_TXPWR err=0x0 min=-24 max=18');
    // Classic opcode fix proof: 0x0C3A/0x0C1E validate-and-ack —
    // the guest Illegal Command warnings must be absent.
    expect(serial).not.toContain('Illegal Command');
    expect(serial).not.toContain('opcode=0x0c3a');
    expect(serial).not.toContain('opcode=0x0c1e');
    // 0 exceptions/panic on the guest serial.
    expect(serial).not.toContain('Guru Meditation');
    expect(serial).not.toContain('panic');
    expect(serial).not.toContain('abort() called');
    expect(serial).not.toContain('BTC_SPP_START_FAIL');
    expect(serial).not.toContain('BTC_SPP_INIT_FAIL');
    // Host truth: VHCI session installed from the symbols ELF
    // (rc=0). LE connect truth is absent by design (no connection
    // in a Classic SPP acceptor) — asserted only if it appears.
    const install = installTruth();
    expect(install, 'BLE virtual install line present').not.toBeNull();
    expect(install.rc).toBe(0);
    expect(install.via).toBe('bleElfUrl');
    expect(install.bytes).toBeGreaterThan(0);
    if (truth) {
      expect(truth.elfRc).toBe(0);
      expect(truth.connectRc).toBe(0);
    }
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
