import { test, expect } from '@playwright/test';

// ESP32-H2 Bluetooth LE cell (2026-12-15, pin 58194aba repin-14;
// supersedes e59a5a2f repin-10 — BLE exports unchanged across the repin):
// Mirror of esp32-virt-ble-c5.spec.js (the compiled-sketch + built-in
// virtual-controller cell) retargeted to openhw-esp32h2.
//
// Audit truth behind this cell (do not weaken):
//  - Silicon: BLE + IEEE 802.15.4, NO Wi-Fi (IDF v5.5.4 esp32h2 soc_caps.h:
//    SOC_BLE_SUPPORTED, SOC_IEEE802154_SUPPORTED; no SOC_WIFI caps).
//  - BOARD_FQBN.esp32h2 = esp32:esp32:esp32h2 exists in arduino-esp32 core
//    3.3.10 (simulatorConstants.js:119-121; boards.txt:586 'ESP32H2 Dev
//    Module'), so the backend compiles guest sketches for H2. The chips
//    spec compile probe (esp32sim-chips.spec.js 'openhw-esp32h2 BLE guest
//    sketch compiles on backend') proved a BLEDevice::init sketch for
//    esp32:esp32:esp32h2 -> bin+elf; this cell compiles the full
//    Bluedroid GATT-server sketch (same shape proven on C5/S3) in-browser.
//  - Engine at the pin (bridge 58194aba from engine 288992b5; enable_ble
//    present since f790cf42): esp32h2
//    SocBus::enable_ble exists with the same ELF-symbol install as C5/C6
//    (esp32h2/src/soc.rs:48) and esp32h2/src/ble.rs is the native VHCI
//    transport requiring esp_app_desc.idf_ver v5.5.x — the chips-spec
//    H2-BLE comment ('runtime blocked by boot stall' + radio154 predating
//    f09555bf) is stale: the H2 Arduino boot cell in that spec now runs
//    live ('H2 boots to setup() on pin 2c2f2aa2') and squash b5363b6c
//    (ancestor of f790cf42) carries the radio154 C5/H2 dispatch.
//  - Runner: Esp32ScRunner.startBle() has no chip gate; it installs the
//    controller from the backend-supplied guest ELF (firmwareElf ->
//    esp32sim_ble_virtual) when attrs ble:1 + bleConnect:connect are set.
// Verdict = guest serial advertising marker + engine host-truth
// (advertising + connected handle) lines, exactly the C5 cell's strength.
// Env: H2BLE_ONLY=probe|ble (comma list allowed; unset = all).
//
// LIVE PASS (2026-12-15, pin 58194aba repin-14, --workers=1 serial):
//  - Backend compile probe (direct POST /api/compile/async, fqbn
//    esp32:esp32:esp32h2, full sketch below): DONE artifacts [bin, elf]
//    (pre-crash miss 19s exec=16067ms ok=true; rerun cache hit 5s, sizes
//    bin=5592482 elf=15075403 base64 chars identical).
//  - Probe test PASS: ok:true cpuHz=96000000 shaPrefix=58194aba, all
//    esp32sim_ble_virtual* exports present on the pinned bridge.
//  - BLE test PASS (1.9m): guest serial tail verbatim
//    'Advertising as ESP32H2_BLE...' after ESP-ROM:esp32h2-20221101 /
//    entry 0x4083c2d0; host truth elfRc=0 connectRc=0 lines verbatim:
//    '[ble] t=0.284655s advertising service=181a name="ESP32H2_BLE"
//    data=02010603031a180c09455350333248325f424c45' (flags + UUID 181a +
//    complete name ESP32H2_BLE) and '[ble] t=0.297078s connected
//    handle=0x0001 guest=peripheral'. Verdict ok/pass true, reasons [].
//  Gates at run (final rule >=4096M x2, load1<=12): probe readings
//  6450M/7.34 + 6341M/7.13 PSI-full-avg10 0.00; ble readings 6168M/7.71
//  + 6157M/7.98 PSI 0.00. Software-GL env used for both runs.

const ONLY = (process.env.H2BLE_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const onlyOk = (key) => !ONLY.length || ONLY.includes(key);

const BLE_H2_SKETCH = [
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
  '  BLEDevice::init("ESP32H2_BLE");',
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
  '  Serial.println("Advertising as ESP32H2_BLE...");',
  '}',
  'void loop() { delay(1000); }',
].join('\n');

// In-page feature detection on the pinned bridge: the virtual-controller
// exports must exist and the esp32h2 factory must construct before any
// live BLE claim. Returns { ok, reason, exports, cpuHz } — never faked.
async function probeBridge(page) {
  return page.evaluate(async () => {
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
      try { mem_set(w, buf, p); return f(p, buf.length); } finally { w.esp32sim_free(p, buf.length); }
    };
    function mem_set(ww, buf, p) { new Uint8Array(ww.memory.buffer).set(buf, p); }
    let emu = 0;
    let cpuHz = 0;
    try {
      emu = Number(withText('esp32h2', (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
      if (emu && typeof w.esp32sim_cpu_hz === 'function') cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
    } catch { emu = 0; }
    if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map((b) => b.toString(16).padStart(2, '0')).join('');
    let reason = '';
    if (missing.length) reason = `pinned bridge missing exports: ${missing.join(',')}`;
    else if (!emu) reason = "esp32sim_new_bridge('esp32h2') returned null on this pin";
    return { ok: !missing.length && !!emu, reason, missing, cpuHz, shaPrefix: sha.slice(0, 8), bleExports: names.filter((n) => n.startsWith('esp32sim_ble')).sort() };
  });
}

test.describe('esp32sim H2 BLE (virtual controller, compiled Bluedroid GATT server)', () => {
  test.setTimeout(360000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('H2BLE_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('H2BLE_WORKER:', t.slice(0, 500));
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

  test('probe: pinned bridge exposes esp32sim_ble_virtual* and constructs esp32h2 @96MHz', async ({ page }) => {
    test.skip(!onlyOk('probe'), 'H2BLE_ONLY filter');
    const r = await probeBridge(page);
    console.log('H2BLE_PROBE', JSON.stringify(r));
    expect(r.bleExports).toContain('esp32sim_ble_virtual');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_command');
    expect(r.bleExports).toContain('esp32sim_ble_virtual_take');
    expect(r.shaPrefix).toBe('58194aba');
    expect(r.ok, r.reason).toBe(true);
    expect(r.cpuHz).toBe(96000000);
  });

  test('BLEDevice GATT server advertises and virtual peer connects on openhw-esp32h2', async ({ page }) => {
    test.skip(!onlyOk('ble'), 'H2BLE_ONLY filter');
    const probe = await probeBridge(page);
    console.log('H2BLE_PROBE_BEFORE_LIVE', JSON.stringify(probe));
    // Feature-detect per board: no virtual controller / no H2 construct on
    // this pin -> honest skip naming the missing piece, never a fake pass.
    test.skip(!probe.ok, `H2 BLE unavailable on pinned bridge ${probe.shaPrefix}: ${probe.reason}`);
    expect(probe.shaPrefix).toBe('58194aba');
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{
        id: 'board1', type: 'openhw-esp32h2', x: 100, y: 100,
        attrs: { ble: '1', bleConnect: 'connect', macAddress: '24:6F:28:15:00:01' },
      }],
      wires: [],
      code,
    }), BLE_H2_SKETCH);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, serialNeedle: 'Advertising as ESP32H2_BLE...', telemetryMode: 'detail',
    }));
    console.log('H2BLE_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: String(verdict.serial || '').slice(-600),
    }));
    const truth = hostTruth();
    console.log('H2BLE_HOST', JSON.stringify(truth));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('Advertising as ESP32H2_BLE...');
    expect(truth).not.toBeNull();
    expect(truth.elfRc).toBe(0);
    expect(truth.connect).toBe('connect');
    expect(truth.connectRc).toBe(0);
    const lines = (truth.lines || []).map(String).join('\n');
    expect(lines).toContain(' advertising ');
    expect(lines).toContain('connected handle=0x0001 guest=peripheral');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});
