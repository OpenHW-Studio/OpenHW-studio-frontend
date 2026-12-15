import { test, expect } from '@playwright/test';
import { readFileSync, existsSync } from 'fs';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-S31 Bluetooth LE (Bluedroid/VHCI) cell — LIVE PASS (authored
// prep 2026-12-15 at pin 3887ce52 repin-15, fixture missing then;
// live run 2026-12-15 FE md 5ab11c88, pin fa57dfae repin-21).
// LIVE PASS evidence (serial --workers=1, own preview :5551, 2 passed
// 1.8m; two consecutive runs, final run with the tightened asserts):
//  - Probe PASS: sha fa57dfae1f0ff4d106c396faf1eddefbaf3897cb811a10da7018db0705dc8cfc
//    == chips PINNED, esp32s31 constructs @320000000 Hz, all
//    esp32sim_ble_virtual* exports present.
//  - Gate opening verbatim: {"pinned":"fa57dfae","pinGateOpen":true,
//    "haveBin":true,"haveElf":true} (fs existsSync on the fixture pair).
//  - Served fixture sha == disk sha: bin e98013fbf18036dba54c79a5e98a34385010be535f616bdbe29ffd80b211d945,
//    symbols elf 59ed8ae30ac360f3d40b561c0c0b4268b208729148af7e05e0910c7bcf4ab5cc
//    (rebuilt fixture, md 5ab11c88: 128-bit adv UUID, txpower off,
//    10 VHCI symbols incl get_status; update the startsWith pins below
//    if the fixture is rebuilt again).
//  - GATT verdict ok:true pass:true reasons=[]; guest serial contains
//    'BLE_ADV_CFG err=0x0' and 'Advertising as ESP32S31_BLE...'.
//  - Host truth verbatim: elfRc=0 connectRc=0 and
//    '[ble] t=0.210263s advertising name="ESP32S31_BLE" service=181a
//    name="ESP32S31_BLE" data=0201060d0945535033325333315f424c45
//    03031a18051206001000' + '[ble] t=0.212785s connected
//    handle=0x0001 guest=peripheral'.
//  Gates (final rule >=4096MiB x2, load1<=12): run1 readings
//  9451276kB/6.62 + 9374456kB/7.45; run2 10109760kB/7.69 +
//  9943452kB/7.32; PSI-full-avg10 0.00. Software-GL env used.
// Mirror of esp32sim-h2-ble.spec.js (compiled Bluedroid GATT server,
// ble:'1', bleConnect:'connect', host truth elfRc/connectRc, serial
// 'Advertising as ...') + esp32sc-ble.spec.js FIXEDBIN shape, retargeted
// to openhw-esp32s31.
//
// ENGINE EVIDENCE (sperte/esp32sim, docs/evidence/s31-ble-vhci-2026-12-15/
// README.md, engine 43437128 'esp32s31: mount VHCI guest transport for
// Bluetooth LE' + 2f677356 'esp-soc ble vhci: Abi.tx_power becomes Option'):
//  - IDF v6.1 hci_driver_standard.c VHCI contract: esp_vhci_host_* trio
//    (components/bt/include/esp32s31/include/esp_bt.h:329-357;
//    components/bt/porting_btdm/transport/driver/vhci/
//    hci_driver_standard.c:301-334 — register stores callback and requires
//    ESP_BT_CONTROLLER_STATUS_ENABLED; send requires ENABLED/non-NULL/
//    non-zero len; available == ENABLED), RAM/VHCI default
//    (transport/Kconfig.in:7-13; controller/esp32s31/bt.c:35,184,287,
//    314-318 esp_bt_controller_init/_enable + HCI_TRANSPORT_VHCI).
//  - Config-mode offset 196 MEASURED: esp_bt_ctrl_le_config_t = 120,
//    esp_bt_ctrl_bredr_config_t = 64, bluetooth_mode at +12 in the btdm
//    config => combined offset 196 (headers compiled riscv32-esp-elf-gcc,
//    sizes via nm -S; esp32s31/src/ble.rs VhciBus config_mode: Some(196),
//    SRAM 0x2f000000..0x2f080000, tx_power: None — esp_ble_tx_power_* runs
//    guest library code on S31, NimBLE-host/UART-HCI guests not hooked).
//  - esp32s31 ble:: 11 hermetic tests incl guest-task poll delivery +
//    HCI reset/connect (trampoline task creation + config-mode enable,
//    NULL/IDLE refusal, guest-task receive/send-ready/delay poll, VHCI
//    register/available/send, missing-symbol refusals, session HCI
//    Reset/connect, paced BR/EDR create/inquiry, guest/host SCO):
//    `cargo test -p esp32s31 --lib ble::` 11 passed (evidence README).
//    BT modem register map remains unsourced/unmodelled — no register
//    behaviour invented; only the packet seam is mounted.
//
// PIN GATE (mirrors esp32sim-c61-boot.spec.js): PINNED_WASM_SHA256 is
// parsed live from esp32sim-chips.spec.js, never hardcoded as the
// expectation. Engine md 43437128+2f677356 were NOT in repin-15
// (3887ce52) and ARE in repin-16: FE md 8f03d0ae mirrored pin
// 6de3f06bc0df427cd1576aa8f51f5a8fb7d7ba6278d5fb7a9d8bef32ca11ca1e
// (engine 7071434a, S31 VHCI inside), so this spec's pin gate (chips
// PINNED != 3887ce52...) now auto-satisfies with no edit. The live
// GATT cell additionally requires the bridge feature probe (esp32s31
// constructs + esp32sim_ble_virtual* exports, served sha == PINNED).
// Never run the live asserts on pin 3887ce52: there the S31 VHCI guest
// rewrite (esp32s31/src/ble.rs mount) is absent from the wasm.
//
// COMPILE PATH PROBLEM (why FIXEDBIN, not the H2 compiled-sketch path):
// arduino-esp32 3.3.10 boards.txt has NO esp32s31 FQBN (boards-registry
// esp32s31 row: 'no-arduino-compile'), so the backend cannot compile a
// Bluedroid sketch for S31 — do not fake a compile here. The live cell
// therefore expects an IDF v6.1 S31 Bluedroid FIXEDBIN fixture pair
// (fixtures-lane territory, exact paths this spec gates on):
//   public/firmware/esp32s31-ble-flash.bin    merged flash (0xFF prefix,
//     bootloader@0x2000 / ptable@0x8000 / app@0x10000, s31-*-merged
//     convention as esp32s31-wifi-fixture-NOTICE.txt) + NOTICE with shas
//   public/firmware/esp32s31-ble-symbols.elf  symbol-only ELF via engine
//     tools/make-ble-symbols-elf.py (VHCI hook symbols, like
//     esp32sc-c3-ble-symbols.elf) for the runner's bleElfUrl install.
// The fixture pair landed rebuilt on md 5ab11c88 (shas in the LIVE
// PASS block above; native proof exit 0, Advertising @0.220s emulated,
// HCI 2008/2009/200A CC0). The GATT cell's fs-existence gate therefore
// auto-opened with no spec-logic change; if either file is removed the
// cell skip-converts with the precise BLOCKED-fixture reason below.
// Missing piece, exactly: an IDF v6.1 ESP32-S31 Bluedroid GATT-server
// guest-app build (BLEDevice-equivalent: init name 'ESP32S31_BLE',
// service 181A / char 2A6E, prints 'Advertising as ESP32S31_BLE...'),
// merged to esp32s31-ble-flash.bin + VHCI symbols ELF. BLE_S31_SKETCH
// below is the reference guest shape for that fixture lane (the H2
// sketch retargeted); it is NOT compiled in-browser.
//
// Runner: Esp32ScRunner.startBle() has no chip gate (esp32sc-runner.ts:
// 959-999; called pre-boot at :4289) — it installs the controller from
// bleElfUrl / backend ELF via esp32sim_ble_virtual when ble:'1' +
// bleConnect:'connect' are set, so the FE side needs no S31 BLE wiring
// change once pin >= repin-16 + fixture land. Verdict = guest serial
// advertising marker + engine host-truth (elfRc/connectRc, advertising +
// connected handle 0x0001 lines), exactly the H2/C3 cells' strength.
// Env: S31BLE_ONLY=probe|ble (comma list allowed; unset = all).

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();
// Repin-15 pin (FE md a0c09620). Engine S31 VHCI mount 43437128 /
// 2f677356 landed after this pin; repin-16 (queued, main lane) is the
// first pin that may carry it. Live GATT asserts are gated on the
// chips PINNED const having moved past this sha.
const PRE_REPIN16_PINNED_SHA256 = '3887ce52735bbfdabfdd1f55c6dbfc4163e414d17baf9c8455812a1e05f6a877';
const FW = '/firmware/esp32s31-ble-flash.bin';
const ELF = '/firmware/esp32s31-ble-symbols.elf';
const FIXTURE_BIN = join(HERE, '..', '..', 'public', 'firmware', 'esp32s31-ble-flash.bin');
const FIXTURE_ELF = join(HERE, '..', '..', 'public', 'firmware', 'esp32s31-ble-symbols.elf');
const FIXTURE_REASON = 'awaiting S31 Bluedroid FIXEDBIN fixture (no FQBN compile path); engine VHCI seam proven hermetically in esp32s31 ble:: tests';
const PIN_REASON = `BLOCKED-pin: PINNED_WASM_SHA256 still repin-15 ${PRE_REPIN16_PINNED_SHA256.slice(0, 8)} (engine VHCI mount 43437128 + esp-soc 2f677356 not in pin); awaiting repin-16 main-lane mirror (chips PINNED const changed from 3887ce52)`;

const ONLY = (process.env.S31BLE_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const onlyOk = (key) => !ONLY.length || ONLY.includes(key);

// Reference guest shape for the (not-yet-built) FIXEDBIN fixture lane:
// the esp32sim-h2-ble.spec.js Bluedroid GATT server retargeted to S31.
// NOT compiled here — arduino-esp32 3.3.10 has no esp32s31 FQBN.
const BLE_S31_SKETCH = [
  '#include <BLEDevice.h>',
  '#include <BLEServer.h>',
  '#include <BLEUtils.h>',
  '#include <BLE2902.h>',
  '#define SERVICE_UUID        "181A"',
  '#define CHARACTERISTIC_UUID "2A6E"',
  'BLECharacteristic *pCharacteristic;',
  'bool deviceConnected = false;',
  'class MyServerCallbacks : public BLEServerCallbacks {',
  '  void onConnect(BLEServer* pServer) { deviceConnected = true; }',
  '  void onDisconnect(BLEServer* pServer) { deviceConnected = false; BLEDevice::startAdvertising(); }',
  '};',
  'void setup() {',
  '  Serial.begin(115200);',
  '  BLEDevice::init("ESP32S31_BLE");',
  '  BLEServer *pServer = BLEDevice::createServer();',
  '  pServer->setCallbacks(new MyServerCallbacks());',
  '  BLEService *pService = pServer->createService(SERVICE_UUID);',
  '  pCharacteristic = pService->createCharacteristic(',
  '    CHARACTERISTIC_UUID,',
  '    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY',
  '  );',
  '  pCharacteristic->addDescriptor(new BLE2902());',
  '  pService->start();',
  '  BLEAdvertising *pAdvertising = BLEDevice::getAdvertising();',
  '  pAdvertising->addServiceUUID(SERVICE_UUID);',
  '  pAdvertising->setScanResponse(true);',
  '  BLEDevice::startAdvertising();',
  '  Serial.println("Advertising as ESP32S31_BLE...");',
  '}',
  'void loop() { delay(1000); }',
].join('\n');

// In-page feature detection on the pinned bridge (mirrors h2-ble
// probeBridge, retargeted): ble_virtual exports present + the esp32s31
// factory constructs @320MHz, and the served wasm sha matches the
// chips-spec PINNED const parsed above. Returns { ok, reason, ... } —
// never faked. Live-runnable on repin-15 already (S31 construct +
// ble_virtual exports predate the VHCI mount); the VHCI guest rewrite
// itself is only exercised by the fixture-gated GATT cell.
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

test.describe('esp32sim S31 BLE (VHCI virtual controller, Bluedroid GATT server FIXEDBIN)', () => {
  test.setTimeout(360000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('S31BLE_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('S31BLE_WORKER:', t.slice(0, 500));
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
    const line = workerLines.find((l) => l.includes('BLE host truth'));
    if (!line) return null;
    try { return JSON.parse(line.slice(line.indexOf('{'))); } catch { return null; }
  }

  test('probe: pinned bridge exposes esp32sim_ble_virtual* and constructs esp32s31 @320MHz (sha == chips PINNED)', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'S31BLE_ONLY filter');
    expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
    const r = await probeBridge(page);
    console.log('S31BLE_PROBE', JSON.stringify(r));
    expect(r.bleExports).toContain('esp32sim_ble_virtual');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_command');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_take');
    expect(r.sha).toBe(PINNED_WASM_SHA256);
    expect(r.ok, r.reason).toBe(true);
    expect(r.cpuHz).toBe(320000000);
  });

  test('Bluedroid GATT server advertises and virtual peer connects on openhw-esp32s31 (FIXEDBIN fixture)', async ({ page }) => {
    test.skip(!onlyOk('ble'), 'S31BLE_ONLY filter');
    // Gate 1 — pin >= repin-16: chips PINNED must have moved past
    // repin-15 3887ce52 (main-lane mirror of engine >=43437128).
    test.skip(PINNED_WASM_SHA256 === PRE_REPIN16_PINNED_SHA256, PIN_REASON);
    // Gate 2 — FIXEDBIN fixture pair present in-tree (no esp32s31 FQBN
    // compile path exists; never fake a backend compile for S31).
    const haveBin = existsSync(FIXTURE_BIN);
    const haveElf = existsSync(FIXTURE_ELF);
    console.log('S31BLE_GATES', JSON.stringify({
      pinned: PINNED_WASM_SHA256.slice(0, 8),
      pinGateOpen: PINNED_WASM_SHA256 !== PRE_REPIN16_PINNED_SHA256,
      haveBin, haveElf,
    }));
    test.skip(!haveBin || !haveElf,
      `${FIXTURE_REASON} — missing ${!haveBin ? `public/firmware/esp32s31-ble-flash.bin ` : ''}${!haveElf ? 'public/firmware/esp32s31-ble-symbols.elf' : ''} (IDF v6.1 S31 Bluedroid GATT-server fixture + VHCI symbols ELF, fixtures lane)`);
    // Gate 3 — feature probe on the served bridge (sha == new PINNED,
    // esp32s31 constructs, ble_virtual exports present).
    const probe = await probeBridge(page);
    console.log('S31BLE_PROBE_BEFORE_LIVE', JSON.stringify(probe));
    test.skip(!probe.ok, `S31 BLE unavailable on pinned bridge ${probe.shaPrefix}: ${probe.reason}`);
    expect(probe.sha).toBe(PINNED_WASM_SHA256);
    // Served fixture pair must be the in-tree (new-build) copies:
    // sha256 over HTTP == sha256 over public/firmware on disk.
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
    console.log('S31BLE_FIXTURE_SHA', JSON.stringify({ served: servedFixture, disk: diskFixture }));
    expect(servedFixture.bin).toBe(diskFixture.bin);
    expect(servedFixture.elf).toBe(diskFixture.elf);
    expect(servedFixture.bin.startsWith('e98013fb')).toBe(true);
    expect(servedFixture.elf.startsWith('59ed8ae3')).toBe(true);
    const setup = await page.evaluate((cfg) => window.OpenHWE2E.setupCircuit(cfg), {
      components: [{
        id: 'board1', type: 'openhw-esp32s31', x: 100, y: 100,
        attrs: {
          firmware: FW, bleElfUrl: ELF, ble: '1', bleConnect: 'connect',
          macAddress: '24:6F:28:15:00:02',
        },
      }],
      wires: [],
      // Reference guest shape only (BLE_S31_SKETCH in this file); the
      // FIXEDBIN firmware attr above is what actually boots.
      code: '// fixed IDF v6.1 S31 Bluedroid GATT-server firmware (FIXEDBIN)',
    });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'Advertising as ESP32S31_BLE...', telemetryMode: 'detail',
    }));
    const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
    const serial = snapSerial + String(verdict.serial || '');
    console.log('S31BLE_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: serial.slice(-2500),
    }));
    const truth = hostTruth();
    console.log('S31BLE_HOST', JSON.stringify(truth));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(serial).toContain('BLE_ADV_CFG err=0x0');
    expect(serial).toContain('Advertising as ESP32S31_BLE...');
    expect(truth).not.toBeNull();
    expect(truth.elfRc).toBe(0);
    expect(truth.connect).toBe('connect');
    expect(truth.connectRc).toBe(0);
    const lines = (truth.lines || []).map(String).join('\n');
    expect(lines).toContain(' advertising ');
    expect(lines).toContain('service=181a');
    expect(lines).toContain('name="ESP32S31_BLE"');
    expect(lines).toContain('connected handle=0x0001 guest=peripheral');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
