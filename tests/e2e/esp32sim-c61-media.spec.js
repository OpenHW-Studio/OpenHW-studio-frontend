import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 media rows — I2S TX capture, I2S RX stimulus, SD-over-SPI,
// USB Serial/JTAG (FE lane, 2026-12-15): browser cells reachable via
// the IDF core fixture + bridge seams. USJ + SD-SPI guest fixtures
// landed (FE md e421015e) and their cells are LIVE below, gated on
// fixture presence (c61-core pattern); I2S cells were skip-converted
// for the GDMA-v2 engine fault and are un-gated on repin-26 below
// (engine AhbLayout::C61, pin 336e528c; old 0x107 evidence retained).
// No FEATURES flip here — the main lane flips rows per live PASS.
//
// Filter: C61MEDIA_ONLY=probe|i2s-tx|i2s-rx|sdspi|usj (serial --workers=1).
//
// === PIN GATE (auto-clears on the repin-24 mirror) ===
// PINNED_WASM_SHA256 is parsed live from esp32sim-chips.spec.js
// (c61-core shape), never hardcoded. Prefixes predating the engine
// C61 IDF boot-chain fixes 864f1210 (SPI_MEM AXI_ADDR_CTRL +0x178,
// cache op offsets, efuse SYS2, user counters) are denylisted below
// (b63954ad repin-23 + older): under those pins a FIXEDBIN guest
// stalls in ROM/bootloader before app_main, so guest cells skip
// BLOCKED-pin. At authoring time md a60bcb8f already carries repin-24
// (PINNED e8f0efc5…, engine 704772ac incl. 864f1210) — the gate is
// OPEN; the remaining blocker for every guest row is the fixture.
//
// === FIXTURE AUDIT (this lane, verbatim census) ===
// FE public/firmware matching c61: ONLY
//   esp32c61-core-fixture.bin (sha256 57396a27…, 344704 B, FE 3e82c2bc)
//   esp32c61_rev100_rom.elf
// Engine esp32c61/firmware/: c61-core.bin + c61-core-merged.bin (the
// merged file IS sha 57396a27…) — no other .bin. The core guest
// (engine tools/c61-core/main/main.c) stages UART1/GPIO/ADC1/TSENS/
// I2C0/SPI2/LEDC to C61_CORE_DONE only: NO I2S stage, NO SD stage, NO
// USJ stage (grep i2s/sd/usb in main.c: only PIN_I2C_SDA hits).
// The Arduino route is equally absent: boards.txt 3.3.10 carries the
// hidden esp32c61 board but esp32c61-libs is unpublished thru 4.0.0
// (backend job 1e32f705 failed 400 bootloader_qio_80m.elf missing;
// FE resolver sentinel unsupported:esp32c61:no-arduino-compile) — see
// esp32sim-c61-chips.spec.js COMPILE-PATH AUDIT. So the mirrored
// Arduino sketches (i2s-chips txCode/micCode, sdspi-chips sdCode,
// usbserial sketchFor) cannot compile for C61 today; an IDF FIXEDBIN
// builder lane is the only guest route (recipes at the bottom).
//
// === ENGINE MODEL TRUTH (native tests, engine md 704772ac) ===
// I2S TX: esp32c61/tests/i2s_tx.rs — GDMA OUT trigger 3
//   (SOC_GDMA_TRIG_PERIPH_I2S0, IDF v5.5.4 gdma_channel.h:13) walks
//   the OUT chain at 44.1 kHz, left channel into the I2s pcm sink;
//   I2S base 0x6000C000, TX_CONF1 BITS_MOD[18:14], TX_TDM_CTRL 2 slots.
//   Peripherals::new mounts I2s::new_v2_pcr(CPU_HZ, [40M,120M,160M,0]).
// I2S RX: esp32c61/tests/i2s_rx.rs c61_host_pcm_reaches_guest_dma_rx_
//   buffer — host PCM via SocBus::i2s_input (the bridge feed seam)
//   reaches guest memory through GDMA IN trigger 3 + PCR RX clocks;
//   frames [[0x1234,-2345],[0x5678,0x1111],[-30000,30000],[-1,1]] —
//   the same words as the FE mic PATTERN 4660,-2345,22136,4369,
//   -30000,30000,-1,1 (0x1234=4660, 0x5678=22136, 0x1111=4369).
// SD-over-SPI: engine host_bridge SPI_SLAVE_SD=5 (SpiSlave sd_exec;
//   native spi_slave_sd_init17_24_and_wild_sector_rejected,
//   spi_slave_sd_cfg_seed_stream18_cmd12_and_write25) answers guest
//   GP-SPI transfers synchronously; C61 bus.rs:613 mounts the GP-SPI2
//   slave DMA pump. FE runner registers openhw-sd-card kind 5 on
//   hosts 2+3 (esp32sc-runner.ts KINDS 'sd-card':5, slavereg log).
// USB Serial/JTAG: esp32c61/src/periph.rs mounts UsbSerialJtag::new
//   (CPU_HZ) as block 0x0f "USB_SERIAL_JTAG" (src 44) at 0x6000F000
//   (bus.rs EP1_REG +0x0, irq_read.rs FIFO 0x6000_f000 RECV_PKT bit2,
//   CLIC ID 19) — the SAME base/offsets as C6/C5/H2 in
//   esp32sim-usbserial.spec.js (EP1+0, EP1_CONF+4, INT_RAW+8,
//   INT_ENA+0x10, CONF0+0x18). DISTINCT from USB-OTG/DWC2: C61 has no
//   DWC2 port — attach_usb_host is the esp-soc trait default Err
//   (esp-soc/src/soc.rs:329; only S3/P4/S31 override), so the page-host
//   seam esp32sim_usb_attach must rc=1 (no USB-OTG port) and the
//   guest-as-host peer esp32sim_bridge_usb_host_peer_attach rc=-1
//   (probe2 verbatim on repin-22; probe below re-records both).
//
// === PROBE CELL (live on any pin; staging rc only, no row credit) ===
// Fresh esp32c61 constructs per subsystem (wireless-probe shape):
// served sha==PINNED, bridge @160MHz, core-fixture sha 57396a27…;
// I2S pcm/feed port0 16B -> 4 frames accepted (host_bridge.rs
// i2s_pcm returns frames pushed into the PcmInput queue; pre-config
// the queue holds), bad-len/port1 -> -1 (JS Number of the u32MAX
// sentinel through the wasm i32 return), take idle 0 (probe2
// {pcmPort0:4, feedPort0:4, takePort0:0} on repin-22, re-recorded);
// SPI host1 rc1 / host2+3 rc0 (probe2), SD slave kind5 host2+3 rc0,
// host1 rc1 (host_bridge gate !(2||3)->1, chip-independent);
// USB attach rc + host-peer rc verbatim (expect 1 / -1 / -1 above).
//
// === LIVE RUN (2026-12-15, FE md a60bcb8f + pin e8f0efc5 repin-24 —
// pin gate OPEN: pinBlockedForGuest=false; fresh build 87s
// rm -rf dist, own preview :5571 strictPort served sha256 e8f0efc5…
// curl-verified == PINNED, serial --workers=1, software-GL
// LIBGL_ALWAYS_SOFTWARE=1 + MESA_LOADER_DRIVER_OVERRIDE=llvmpipe +
// GALLIUM_DRIVER=llvmpipe (mesa /usr/lib64/dri/swrast_dri.so
// verified), TMPDIR=<wt>/.tmp-vitest; gates at launch: MemAvailable
// 6232/5838 MiB (build), 5973x2 (probe-only), 5567/5527 (full json
// run), PSI full avg10 0.00-0.04, load1 ~23-26 sibling storm):
//   probe PASS (probe-only 28.7s; full 25.0s): C61MEDIA_BRIDGE_PROBE
//     shaOk=true bridge=1998720 cpuHz=160000000, all 13 exports true,
//     i2s {pcmPort0:4, feedPort0Pattern:4, feedBadLen15:-1,
//     feedPort1Pattern:-1, takePort0Idle:0} (u32MAX sentinel JS-seen
//     as -1 through the wasm i32 return — first attempt asserted
//     4294967295 and failed on exactly that, corrected to live truth),
//     spi {host1:1,host2:0,host3:0,dcSet:0,sdSlaveHost1:1,
//     sdSlaveHost2:0,sdSlaveHost3:0}, usb {attachRc:1,
//     portAfterAttach:-1, hostPeerSpeed0:-1, hostPeerSpeed1:-1},
//     coreFixtureDigest=57396a27… bytes=344704.
//   i2s-tx/i2s-rx/sdspi/usj SKIP-convert BLOCKED-fixture (census
//     hits=[] all rows; full recipe text in the skip annotations).
//   Full run: 1 passed, 4 skipped, 0 failed (RC=0). NO guest-live
//     PASS claimed for any media row — rows stay ⏳ until an IDF
//     fixture for the row lands and its live body above goes green.
//
// === 2026-12-15 FIXTURES LANDED (FE md e421015e, this lane) ===
// Binaries committed in public/firmware (sha256 verified this lane):
//   esp32c61-usj-fixture.bin   c207839675a0ed4835624a1932cc5a868e39f05b47b22e8a13b2b95cf0ebcbda
//   esp32c61-sdspi-fixture.bin 5ca700d2d985f1b8e0ddf52302e5c3c978ee61f3766c251ca1477e17ace98ebb
//   esp32c61-i2s-fixture.bin   941721e4dfbcb58a0973769a16f4829d3e7ba3ff6e8e2cd8036be5f4408963a5
// USJ native tokens (engine, --console both): C61_USJ_READY /
//   USJ_PCR_INIT:00000004 / USJ_PCR:00000005 / USJ_CONF0:00000001 /
//   USJ_FREE:1 / USJ_TXDONE:1 / USJ_RAW:00000008 / USJ_DONE (+ guest
//   terminator C61_USJ_DONE), EP1 payload "USJ-HELLO-42" visible on
//   serial slot 0 with board attr console:'both' (S31 USJ cell shape
//   in esp32sim-s31-fixtures7.spec.js).
// SD-SPI native (no card): SD_READY/R0:FF/R8:FF/R41:FF/R58:FF/
//   SD_INIT/R24:FF/DR:FF/SD_WROTE/R17:FF/TOK:FF/SD_BAD:9999/SD_DONE.
//   Guest source tools/c61-sdspi/main/main.c prints R*:%X + SDSPI_*
//   detail lines; with openhw-sd-card on SPI2 CLK6/MOSI7/MISO2/CS8
//   the engine SD slave (kind5) answers: R0:1, R41:0, SDSPI_CMD8
//   R7=000001aa, TOK:FE, SD_BAD:0 (byte-exact i&0xFF block compare).
// I2S: fixture present; cells were SKIPPED for the engine GDMA-v2
//   fault (esp32c61 GDMA layout lane). Un-gated on repin-26 pin
//   336e528c (engine AhbLayout::C61: 2 channel pairs, in-block
//   DONE_DES_ADDR) — native CLI proof (rev100 ROM): C61I_TX_WRITE
//   err=0x0 bytes=64 frames=16 -> C61I_TX_OK writes=16; RX reads
//   err=0x0 bytes=256 … C61I_RX_NOMATCH attempts=120 on native
//   silence, C61I_DONE, 0 exceptions (guest tools/c61-i2s/main/
//   main.c). Browser RX keeps the spec's mic-model pattern assert
//   (driveEsp32I2sRx -> i2s_feed), not the native-silence NOMATCH.
//
// === LIVE RUN 2026-12-16 (FE repin-25 71dce4b9, PINNED 1b9ae4e5) ===
// Fresh build (rm -rf dist, 1m9s), own preview :5571 strictPort,
// served wasm sha == PINNED, serial --workers=1, software-GL:
//   probe PASS (21.9s), sdspi PASS (2.5m: R0:1/R41:0/CMD8 R7=000001aa/
//   OCR=40ff8000/DR:5/TOK:FE/SD_BAD:0/SD_DONE, R24:0 R17:0),
//   usj PASS (2.6m: all USJ_* tokens + USJ-HELLO-42 payload present
//   under console:'both'), i2s-tx evidence FAIL (pass=false, needle
//   I2S_FRAMES_SENT missing, dacTotalFrameCount=0; guest stops at
//   C61I_TX_WRITE err=0x107) → i2s cells keep the GDMA-v2 skip above
//   with this evidence. USJ/SD-SPI rows ready for main-lane flips.
//
// === LIVE RUN 2026-12-16 (FE repin-26 d5d7a358, PINNED 336e528c) ===
// GDMA-v2 skip removed (engine AhbLayout::C61; TX asserts gained the
// guest-sourced/native-proven C61I_TX_WRITE err=0x0 bytes=64
// frames=16 + C61I_TX_OK writes=16 lines, RX pattern assert kept
// unchanged). Fresh build (rm -rf dist, 56.3s), own preview :5571
// strictPort, served wasm sha == 336e528c… and served
// esp32c61-i2s-fixture.bin sha == 941721e4… (curl-verified),
// serial --workers=1, software-GL (LIBGL_ALWAYS_SOFTWARE=1 +
// MESA_LOADER_DRIVER_OVERRIDE=llvmpipe + GALLIUM_DRIVER=llvmpipe;
// /usr/lib64/dri/swrast_dri.so + lvp_icd verified), TMPDIR=<wt>/
// .tmp-vitest. Memory gates (two readings >=4096MiB + PSI full
// avg10<=2): build 5354/6712 PSI 0.00 loads 9.28/7.28; probe
// 6157/6050 PSI 0.00 loads 16.94/13.36 (launch instant dipped to
// 3317MiB/load15.99, probe still PASS); tx 8543/5519 PSI 0.00
// loads 17.66/18.92; rx 4581/7447 PSI 0.00 loads 20.75/19.29.
//   probe PASS (24.9s): shaOk=true, pinBlockedForGuest=false,
//     i2s {pcmPort0:4, feedPort0Pattern:4, feedBadLen15:-1,
//     feedPort1Pattern:-1, takePort0Idle:0}.
//   i2s-tx PASS (2.5m, dacTotalFrameCount=243): C61I_TX_WRITE
//     err=0x0 bytes=64 frames=16 / W:64 / C61I_TX_OK writes=16 /
//     I2S_FRAMES_SENT (NEW:1/INIT:1/EN:1 all err=0x0).
//   i2s-rx PASS (2.5m): MIC_RX_READY/MIC_NEW:1/MIC_INIT:1/MIC_EN:1,
//     C61I_RX_READ attempt=0 err=0x0 bytes=256 words=128,
//     C61I_RX_FIRST8:4660,-2345,22136,4369,-30000,30000,-1,1,
//     MIC_RX_OK:4660,-2345,22136,4369,-30000,30000,-1,1 exact,
//     C61I_DONE. I2S TX/RX C61 rows ready for main-lane flips.
//
// === GUEST RECIPES (IDF fixture builder lane; tokens prescribed) ===
// I2S TX: IDF i2s_std port0 master 44.1k stereo (mirror i2s-chips
//   txCode) on BCK=GPIO4 WS=GPIO5 DOUT=GPIO6 to openhw-max98357;
//   print I2S_READY/NEW:1/INIT:1/EN:1/W:64/I2S_FRAMES_SENT;
//   assert dac totalFrameCount>0 (runner driveEsp32I2s take tap).
// I2S RX: IDF i2s_std port0 master 16k stereo (micCode shape)
//   BCK=GPIO4 WS=GPIO5 DIN=GPIO6 from openhw-inmp441; print
//   MIC_RX_READY/MIC_NEW:1/MIC_INIT:1/MIC_EN:1/MIC_RX_OK:<PATTERN>
//   exact (runner driveEsp32I2sRx -> i2s_feed).
// SD-SPI: raw CMD17/24 recipe (sdspi-chips sdCode shape) on the core
//   fixture's SPI2 pins CLK=GPIO6 MOSI=GPIO7 MISO=GPIO2 CS=GPIO8 to
//   openhw-sd-card (runner derives host2 via spiBusForSck default,
//   registers kind5 on hosts 2+3); assert SD_INIT/TOK:FE/SD_BAD:0/
//   SD_DONE. Builder confirms the pin set on C61 IO_MUX.
// USJ: register poke at 0x6000F000 (usbserial sketchFor shape moved
//   to app_main): INT_ENA=(1<<2)|(1<<3), CONF0=1, stage "USJ-HELLO-42"
//   into EP1, EP1_CONF=1; print C61_USJ_READY/USJ_CONF0:00000001/
//   USJ_FREE:1/USJ_TXDONE:1/USJ_RAW:<hex>/USJ_DONE over UART0.

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

// Pre-864f1210 pins (prefix8), same denylist as esp32sim-c61-core.spec.js.
const BLOCKED_PIN_PREFIXES = [
  'b63954ad', '3887ce52', '34d06c9c', 'e31297db', '2096f870',
  'b2bf0d9f', 'fa57dfae', '5bf4cf95',
];
const PIN_PREFIX8 = PINNED_WASM_SHA256.slice(0, 8);
const PIN_BLOCKED = BLOCKED_PIN_PREFIXES.includes(PIN_PREFIX8);
const BLOCKED_PIN_REASON = `BLOCKED-pin: PINNED ${PIN_PREFIX8 || '(unparsed)'} predates engine C61 IDF boot-chain fixes 864f1210 (SPI_MEM +0x178, cache op offsets, efuse SYS2, user counters) — repin-24 mirror required (main lane bumps PINNED_WASM_SHA256 in esp32sim-chips.spec.js, which clears this gate); guest boot under this pin stalls in ROM/bootloader before app_main`;

const CORE_FIXTURE_SHA256 = '57396a273c08ae4ece35042e51ea16e06a736fd3b76a64516cfd4b4073c03438';
// Media fixtures landed FE md e421015e (native-booted PASS in engine;
// shas census-verified in the tests below via fixtureCensus hits).
const USJ_FIXTURE = 'esp32c61-usj-fixture.bin';
const USJ_FIXTURE_SHA256 = 'c207839675a0ed4835624a1932cc5a868e39f05b47b22e8a13b2b95cf0ebcbda';
const SDSPI_FIXTURE = 'esp32c61-sdspi-fixture.bin';
const SDSPI_FIXTURE_SHA256 = '5ca700d2d985f1b8e0ddf52302e5c3c978ee61f3766c251ca1477e17ace98ebb';
const I2S_FIXTURE = 'esp32c61-i2s-fixture.bin';
const I2S_FIXTURE_SHA256 = '941721e4dfbcb58a0973769a16f4829d3e7ba3ff6e8e2cd8036be5f4408963a5';
// (Former I2S_GDMA_REASON skip, removed on repin-26 — evidence kept
// verbatim:) BLOCKED-engine-GDMA-v2 at pin 1b9ae4e5: fixture present
// but GDMA-v2 layout missing — browser 2026-12-16: I2S_READY/NEW:1/
// INIT:1/EN:1 then C61I_TX_WRITE err=0x107 bytes=0 frames=0; RX
// MIC_EN:1 then C61I_RX_READ err=0x107 bytes=0 repeated; pass=false
// reasons=["serial missing needle: I2S_FRAMES_SENT"], dac=0.
// Repin-26 pin 336e528c carries engine AhbLayout::C61 (native TX
// err=0x0 bytes=64, RX err=0x0) — cells below are live again.
const PATTERN = '4660,-2345,22136,4369,-30000,30000,-1,1';

const ONLY = process.env.C61MEDIA_ONLY || '';
const on = (g) => !ONLY || ONLY === g;

function dumpSerial(name, serial) {
  try {
    fs.mkdirSync('.tmp-vitest/logs', { recursive: true });
    fs.writeFileSync(`.tmp-vitest/logs/${name}`, String(serial || ''));
  } catch { /* diagnostics only */ }
}

// Chromium tree VmRSS (kB) from /proc — CDP ProcessMemory underreports.
function chromiumVmRssKb() {
  let sum = 0;
  try {
    for (const n of readdirSync('/proc')) {
      if (!/^\d+$/.test(n)) continue;
      try {
        if (!readFileSync(`/proc/${n}/cmdline`, 'utf8').includes('chromiumdev_profile')) continue;
        const mm = /VmRSS:\s+(\d+) kB/.exec(readFileSync(`/proc/${n}/status`, 'utf8'));
        if (mm) sum += Number(mm[1]);
      } catch { /* raced exit */ }
    }
  } catch { /* /proc unavailable */ }
  return sum;
}

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C61MEDIA_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|slavereg|dcset|Error|error|abort|Aborted/i.test(t)) {
      console.log('C61MEDIA_CONSOLE:', t.slice(0, 400));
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
}

// In-page bridge probe on fresh esp32c61 constructs (one per subsystem
// so attaches/queues never interfere): served sha, export census,
// I2S feed/take rcs, SPI/SD-slave staging rcs, USB attach/peer rcs,
// and the served core-fixture digest for census context.
async function probeBridge(page) {
  const r = await page.evaluate(async () => {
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
    const has = (n) => typeof w[n] === 'function';
    const NAMES = ['esp32sim_bridge_i2s_pcm', 'esp32sim_bridge_i2s_feed',
      'esp32sim_bridge_i2s_take', 'esp32sim_bridge_spi_set',
      'esp32sim_bridge_spi_slave_set', 'esp32sim_bridge_spi_dc_set',
      'esp32sim_bridge_spi_take', 'esp32sim_usb_attach', 'esp32sim_usb_port',
      'esp32sim_usb_port_op', 'esp32sim_usb_take',
      'esp32sim_usb_host_peer_attach', 'esp32sim_bridge_usb_host_peer_attach'];
    const exportsPresent = {};
    for (const n of NAMES) exportsPresent[n] = typeof w[n] === 'function';
    const out = {
      digest, exportsPresent, bridge: null, cpuHz: 0,
      i2s: null, spi: null, usb: null,
      coreFixtureDigest: null, coreFixtureBytes: null,
    };
    const newBridge = () => Number(withText('esp32c61', (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
    const del = (emu) => { if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } } };

    // Pattern frames (i2s_rx.rs native): [0x1234,-2345],[0x5678,0x1111],
    // [-30000,30000],[-1,1] as stereo i16le = 16 bytes.
    const patternBytes = (() => {
      const frames = [[0x1234, -2345], [0x5678, 0x1111], [-30000, 30000], [-1, 1]];
      const buf = new Uint8Array(16);
      const dv = new DataView(buf.buffer);
      frames.forEach(([l, rr], i) => { dv.setInt16(i * 4, l, true); dv.setInt16(i * 4 + 2, rr, true); });
      return buf;
    })();

    // --- I2S (fresh construct): 16B zeros via _pcm, pattern via _feed,
    // bad length / port1 refusals, idle take (no guest TX yet).
    let emu = newBridge();
    out.bridge = emu || null;
    if (emu) {
      out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
      const i2s = {
        pcmPort0: Number(withBytes(new Uint8Array(16), (p, n) => w.esp32sim_bridge_i2s_pcm(emu, 0, p, n))),
        feedPort0Pattern: Number(withBytes(patternBytes, (p, n) => w.esp32sim_bridge_i2s_feed(emu, 0, p, n))),
        feedBadLen15: Number(withBytes(new Uint8Array(15), (p, n) => w.esp32sim_bridge_i2s_feed(emu, 0, p, n))),
        feedPort1Pattern: Number(withBytes(patternBytes, (p, n) => w.esp32sim_bridge_i2s_feed(emu, 1, p, n))),
        takePort0Idle: Number(withBytes(new Uint8Array(64), (p, n) => w.esp32sim_bridge_i2s_take(emu, 0, p, n))),
      };
      out.i2s = i2s;
      del(emu);
    }
    // --- SPI + SD slave (fresh construct): probe2 staging rcs, then
    // kind-5 (SPI_SLAVE_SD) registration on hosts 2/3 (rc0) and the
    // host1 bad-arg refusal (rc1).
    emu = newBridge();
    if (emu) {
      const ff = new Uint8Array(32).fill(0xff);
      out.spi = {
        host1: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_spi_set(emu, 1, p, n))),
        host2: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_spi_set(emu, 2, p, n))),
        host3: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_spi_set(emu, 3, p, n))),
        dcSet: Number(w.esp32sim_bridge_spi_dc_set(emu, 2, 25, 26)),
        sdSlaveHost1: Number(withBytes(new Uint8Array(0), (p, n) => w.esp32sim_bridge_spi_slave_set(emu, 1, 8, 5, p, n))),
        sdSlaveHost2: Number(withBytes(new Uint8Array(0), (p, n) => w.esp32sim_bridge_spi_slave_set(emu, 2, 8, 5, p, n))),
        sdSlaveHost3: Number(withBytes(new Uint8Array(0), (p, n) => w.esp32sim_bridge_spi_slave_set(emu, 3, 8, 5, p, n))),
      };
      del(emu);
    }
    // --- USB (fresh construct): page-host attach (USB-OTG) and the
    // guest-as-host peer attach (DWC2). C61 has neither port; the
    // device-side USJ peripheral is a different block (0x6000F000).
    emu = newBridge();
    if (emu) {
      const peer = typeof w.esp32sim_bridge_usb_host_peer_attach === 'function'
        ? w.esp32sim_bridge_usb_host_peer_attach : w.esp32sim_usb_host_peer_attach;
      out.usb = {
        attachRc: typeof w.esp32sim_usb_attach === 'function'
          ? Number(w.esp32sim_usb_attach(emu)) : null,
        portAfterAttach: typeof w.esp32sim_usb_port === 'function'
          ? Number(w.esp32sim_usb_port(emu)) : null,
        hostPeerSpeed0: Number(peer(emu, 0x303a, 0x1001, 64, 0)),
        hostPeerSpeed1: Number(peer(emu, 0x303a, 0x1001, 64, 1)),
      };
      del(emu);
    }
    // Served core-fixture digest (census context: this guest has no
    // I2S/SD/USJ stage — see header).
    try {
      const fb = new Uint8Array(await (await fetch('/firmware/esp32c61-core-fixture.bin')).arrayBuffer());
      const fd = await crypto.subtle.digest('SHA-256', fb);
      out.coreFixtureDigest = Array.from(new Uint8Array(fd)).map((b) => b.toString(16).padStart(2, '0')).join('');
      out.coreFixtureBytes = fb.length;
    } catch { /* logged as null */ }
    return out;
  });
  console.log('C61MEDIA_BRIDGE_PROBE', JSON.stringify({
    shaOk: r.digest === PINNED_WASM_SHA256, digest: r.digest,
    bridge: r.bridge, cpuHz: r.cpuHz, exportsPresent: r.exportsPresent,
    i2s: r.i2s, spi: r.spi, usb: r.usb,
    coreFixtureDigest: r.coreFixtureDigest, coreFixtureBytes: r.coreFixtureBytes,
  }));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(r.digest, 'served wasm sha256 != PINNED').toBe(PINNED_WASM_SHA256);
  return r;
}

function assertProbe(r) {
  expect(r.bridge, 'esp32sim_new_bridge(esp32c61) null — pin predates the C61 factory arms').toBeTruthy();
  expect(r.cpuHz).toBe(160000000);
  for (const [name, present] of Object.entries(r.exportsPresent)) {
    expect(present, `bridge export ${name} missing on pinned wasm`).toBe(true);
  }
  expect(r.coreFixtureDigest).toBe(CORE_FIXTURE_SHA256);
  expect(r.coreFixtureBytes).toBe(344704);
  // I2S: port0 accepts 4 frames (16B) via both names; bad len / port1
  // refused (u32MAX sentinel, JS-seen -1); idle TX take drains 0.
  expect(r.i2s, 'i2s probe section ran').toBeTruthy();
  expect(r.i2s.pcmPort0, 'i2s_pcm port0 16B (probe2 verbatim)').toBe(4);
  expect(r.i2s.feedPort0Pattern, 'i2s_feed port0 pattern 16B').toBe(4);
  expect(r.i2s.feedBadLen15, 'i2s_feed 15B not a whole stereo-frame count (u32MAX seen as -1)').toBe(-1);
  expect(r.i2s.feedPort1Pattern, 'i2s_feed port1 (C61 has I2S0 only; u32MAX seen as -1)').toBe(-1);
  expect(r.i2s.takePort0Idle, 'i2s_take port0 idle (probe2 verbatim)').toBe(0);
  // SPI/SD staging (probe2 + kind5 registration).
  expect(r.spi, 'spi probe section ran').toBeTruthy();
  expect(r.spi, 'spi staging {host1:1,host2:0,host3:0,dcSet:0,sd:1/0/0}').toEqual({
    host1: 1, host2: 0, host3: 0, dcSet: 0, sdSlaveHost1: 1, sdSlaveHost2: 0, sdSlaveHost3: 0,
  });
  // USB: no USB-OTG/DWC2 port on C61 (attach rc1, port u32MAX after the
  // refused attach); guest-as-host peer refused rc-1 at both speeds.
  // The USJ device peripheral (0x6000F000) is separate and mounted.
  expect(r.usb, 'usb probe section ran').toBeTruthy();
  expect(r.usb.attachRc, 'esp32sim_usb_attach on esp32c61 (no USB-OTG port)').toBe(1);
  expect(r.usb.portAfterAttach, 'esp32sim_usb_port after refused attach (u32MAX seen as -1)').toBe(-1);
  expect(r.usb.hostPeerSpeed0, 'usb_host_peer_attach speed0 bad-arg (probe2 verbatim)').toBe(-1);
  expect(r.usb.hostPeerSpeed1, 'usb_host_peer_attach speed1 (no DWC2 on C61)').toBe(-1);
}

// Node-side FIXEDBIN census: FE public/firmware entries naming both
// c61 and the row kind. Empty today for every media row (header audit).
function fixtureCensus(kindRe, tag) {
  const dir = join(HERE, '..', '..', 'public', 'firmware');
  let names = [];
  try { names = readdirSync(dir); } catch { /* missing dir reads as none */ }
  const hits = names.filter((n) => /c61/i.test(n) && kindRe.test(n));
  console.log(`C61MEDIA_FIXTURE_${tag}`, JSON.stringify({ dir, hits, c61All: names.filter((n) => /c61/i.test(n)) }));
  return hits;
}

const COMPILE_BLOCKER = 'Arduino route also blocked upstream: esp32c61-libs unpublished in all published arduino-esp32 cores thru 4.0.0 (backend job 1e32f705 failed 400 bootloader_qio_80m.elf missing; FE resolver sentinel unsupported:esp32c61:no-arduino-compile, hardwareUtils.js:121-122), so the mirrored i2s/sdspi/usbserial sketches cannot compile for C61.';

function fixtureBlocker(row, recipe) {
  return `BLOCKED-fixture: expected C61 ${row} FIXEDBIN in FE public/firmware is absent (census in C61MEDIA_FIXTURE log above). Engine model + bridge seams are live (probe rcs this run) — only the guest binary is missing. ${COMPILE_BLOCKER} Recipe for the IDF fixture builder lane: ${recipe} Un-skips when the fixture lands in public/firmware (then the live body below runs: board-alone/host-component wiring + verbatim guest-token asserts).`;
}

// FIXEDBIN board run (esp32sim-c61-core.spec.js runFixture shape).
async function runFixture(page, circuit, needle, opts = {}) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), circuit);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), {
    forMs: 120000, serialNeedle: needle, telemetryMode: 'detail', ...opts,
  });
  const snapSerial = String((await page.evaluate(() => window.OpenHWE2E.snapshot()))?.serialText || '');
  return { verdict, serial: snapSerial + String(verdict.serial || '') };
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

test.describe('esp32sim C61 media (probe + I2S TX/RX, SD-over-SPI, USB Serial/JTAG live-gated)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: esp32c61 @160MHz; i2s feed/take, spi+SD-slave staging, usb attach/peer rcs verbatim on pinned bridge', async ({ page }) => {
    test.skip(!on('probe'), 'C61MEDIA_ONLY filter');
    console.log('C61MEDIA_PIN', JSON.stringify({
      pinned: PINNED_WASM_SHA256, prefix8: PIN_PREFIX8, pinBlockedForGuest: PIN_BLOCKED,
    }));
    const r = await probeBridge(page);
    assertProbe(r);
    console.log('C61MEDIA_RSS_KB', chromiumVmRssKb());
  });

  test('i2s-tx: guest I2S TX -> MAX98357 dac tap (FIXEDBIN live, fixture-gated; GDMA v2 un-gated repin-26)', async ({ page }) => {
    test.skip(!on('i2s-tx'), 'C61MEDIA_ONLY filter');
    const r = await probeBridge(page);
    assertProbe(r);
    test.skip(PIN_BLOCKED, BLOCKED_PIN_REASON);
    const hits = fixtureCensus(/i2s/i, 'I2S');
    if (!hits.length) {
      test.skip(true, fixtureBlocker('i2s-tx', 'IDF i2s_std port0 44.1k stereo (i2s-chips txCode shape) BCK=GPIO4 WS=GPIO5 DOUT=GPIO6, print I2S_READY/NEW:1/INIT:1/EN:1/W:64/I2S_FRAMES_SENT; commit as public/firmware/esp32c61-i2s-fixture.bin (one bin may also carry the RX stage).'));
    }
    // Live mirror body (runs once the fixture lands): DAC tap truth.
    const { verdict, serial } = await runFixture(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c61', attrs: { firmware: `/firmware/${hits[0]}` }, x: 100, y: 100 },
        { id: 'dac1', type: 'openhw-max98357', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO5', to: 'dac1:LRC' },
        { from: 'board1:GPIO4', to: 'dac1:BCLK' },
        { from: 'board1:GPIO6', to: 'dac1:DIN' },
        { from: 'board1:3V3', to: 'dac1:VIN' },
        { from: 'board1:GND.1', to: 'dac1:GND' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN esp32c61 i2s fixture, TX stage)',
    }, 'I2S_FRAMES_SENT', { selectTelemetry: ['dac1'] });
    dumpSerial('c61media-i2s-tx-serial.txt', serial);
    const st = (verdict.liveOop || {}).dac1 || {};
    console.log('C61MEDIA_I2STX_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
      serial: serial.slice(0, 900), dacTotalFrameCount: st.totalFrameCount, dacPeak: st.peakAmplitude,
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest tokens per tools/c61-i2s/main/main.c (native repin-26:
    // C61I_TX_WRITE err=0x0 bytes=64 frames=16 -> C61I_TX_OK writes=16).
    for (const line of ['I2S_READY', 'NEW:1', 'INIT:1', 'EN:1', 'C61I_TX_WRITE err=0x0 bytes=64 frames=16', 'C61I_TX_OK writes=16', 'I2S_FRAMES_SENT']) {
      expect(serial, `guest token missing: ${line}`).toContain(line);
    }
    expect(Number(st.totalFrameCount || 0), 'MAX98357 frame count from guest TX capture').toBeGreaterThan(0);
    await stopPage(page);
  });

  test('i2s-rx: INMP441 host stimulus -> guest exact pattern (FIXEDBIN live, fixture-gated; GDMA v2 un-gated repin-26)', async ({ page }) => {
    test.skip(!on('i2s-rx'), 'C61MEDIA_ONLY filter');
    const r = await probeBridge(page);
    assertProbe(r);
    test.skip(PIN_BLOCKED, BLOCKED_PIN_REASON);
    const hits = fixtureCensus(/i2s/i, 'I2S');
    if (!hits.length) {
      test.skip(true, fixtureBlocker('i2s-rx', 'IDF i2s_std port0 16k stereo RX (i2s-chips micCode shape) BCK=GPIO4 WS=GPIO5 DIN=GPIO6 dma_desc_num=6/dma_frame_num=64, print MIC_RX_READY/MIC_NEW:1/MIC_INIT:1/MIC_EN:1 then MIC_RX_OK:<PATTERN> on the exact mic-model pattern; commit as public/firmware/esp32c61-i2s-fixture.bin (RX stage after TX in one boot is fine).'));
    }
    // Live mirror body (runs once the fixture lands): exact pattern.
    const { verdict, serial } = await runFixture(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c61', attrs: { firmware: `/firmware/${hits[0]}` }, x: 100, y: 100 },
        { id: 'mic1', type: 'openhw-inmp441', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'board1:3V3', to: 'mic1:VDD' },
        { from: 'board1:GND.1', to: 'mic1:GND' },
        { from: 'board1:GND.1', to: 'mic1:L/R' },
        { from: 'board1:GPIO5', to: 'mic1:WS' },
        { from: 'board1:GPIO4', to: 'mic1:SCK' },
        { from: 'board1:GPIO6', to: 'mic1:SD' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN esp32c61 i2s fixture, RX stage)',
    }, 'MIC_RX_OK:');
    dumpSerial('c61media-i2s-rx-serial.txt', serial);
    console.log('C61MEDIA_I2SRX_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, serial: serial.slice(0, 900),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    for (const line of ['MIC_INIT:1', 'MIC_EN:1', `MIC_RX_OK:${PATTERN}`]) {
      expect(serial, `guest token missing: ${line}`).toContain(line);
    }
    await stopPage(page);
  });

  test('sdspi: guest raw CMD24/CMD17 over SPI2 -> openhw-sd-card exact readback (FIXEDBIN live, fixture-gated)', async ({ page }) => {
    test.skip(!on('sdspi'), 'C61MEDIA_ONLY filter');
    const r = await probeBridge(page);
    assertProbe(r);
    test.skip(PIN_BLOCKED, BLOCKED_PIN_REASON);
    const hits = fixtureCensus(/sd/i, 'SDSPI');
    if (!hits.includes(SDSPI_FIXTURE)) {
      test.skip(true, fixtureBlocker('sdspi', `raw CMD0/8/55/41/58 init + CMD24 write block 1 (bytes i&0xFF) + CMD17 readback (esp32sim-sdspi-chips sdCode shape) on core-fixture SPI2 pins CLK=GPIO6 MOSI=GPIO7 MISO=GPIO2 CS=GPIO8, print SD_READY/R0/R8/R41/R58/SD_INIT/R24/DR/SD_WROTE/R17/TOK:FE/SD_BAD:0/SD_DONE; commit as public/firmware/${SDSPI_FIXTURE} sha256 ${SDSPI_FIXTURE_SHA256}.`));
    }
    // Live body: byte-exact card (fixture sha 5ca700d2…, census-gated).
    const { verdict, serial } = await runFixture(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c61', attrs: { firmware: `/firmware/${SDSPI_FIXTURE}` }, x: 100, y: 100 },
        { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO7', to: 'sd1:MOSI' },
        { from: 'board1:GPIO2', to: 'sd1:MISO' },
        { from: 'board1:GPIO6', to: 'sd1:SCK' },
        { from: 'board1:GPIO8', to: 'sd1:CS' },
        { from: 'board1:3V3', to: 'sd1:VCC' },
        { from: 'board1:GND.1', to: 'sd1:GND' },
        { from: 'board1:GND.2', to: 'sd1:CD' },
      ],
      code: '// fixed IDF firmware (FIXEDBIN esp32c61 sdspi fixture)',
    }, 'SD_DONE', { selectTelemetry: ['sd1'] });
    dumpSerial('c61media-sdspi-serial.txt', serial);
    console.log('C61MEDIA_SDSPI_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, serial: serial.slice(0, 900),
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Guest prints (tools/c61-sdspi/main/main.c): R*:%X replies +
    // SDSPI_* detail lines frame the byte-exact block compare.
    // With the engine SD slave answering: R0:1 (idle), R41:0
    // (ready), CMD8 R7 echoes 1aa, CMD24 block 1 written then read
    // back TOK:FE with SD_BAD:0 (all 512 bytes i&0xFF) — the same
    // SD_INIT/TOK:FE/SD_BAD:0 core asserts as the sdspi-chips cells.
    for (const line of ['SD_READY', 'R0:1', 'R41:0', 'SDSPI_CMD8 R1=0x01 R7=000001aa', 'SD_INIT', 'SD_WROTE', 'R17:0', 'TOK:FE', 'SDSPI_TOKEN=0xfe', 'SD_BAD:0', 'SD_DONE']) {
      expect(serial, `guest token missing: ${line}`).toContain(line);
    }
    expect(serial, 'unconnected-card sentinel must not appear with a card attached').not.toContain('SD_BAD:9999');
    await stopPage(page);
  });

  test('usj: guest CONF0/EP1 register TX at 0x6000F000 + EP1 payload on serial slot 0 (FIXEDBIN live, fixture-gated)', async ({ page }) => {
    test.skip(!on('usj'), 'C61MEDIA_ONLY filter');
    const r = await probeBridge(page);
    assertProbe(r);
    test.skip(PIN_BLOCKED, BLOCKED_PIN_REASON);
    const hits = fixtureCensus(/(usj|usb[-_]?serial)/i, 'USJ');
    if (!hits.includes(USJ_FIXTURE)) {
      test.skip(true, fixtureBlocker('usj', `register poke at DR_REG_USB_SERIAL_JTAG_BASE 0x6000F000 (esp32sim-usbserial sketchFor shape in app_main): INT_ENA=(1<<2)|(1<<3), CONF0=1, stage "USJ-HELLO-42" into EP1 (+0x0), EP1_CONF (+0x4)=1; print C61_USJ_READY/USJ_PCR_INIT/USJ_PCR/USJ_CONF0:00000001/USJ_FREE:1/USJ_TXDONE:1/USJ_RAW:<hex>/USJ_DONE over UART0; commit as public/firmware/${USJ_FIXTURE} sha256 ${USJ_FIXTURE_SHA256}.`));
    }
    // Live body: register truth + EP1 payload merged into serial
    // slot 0 (console:'both' route, S31 USJ cell shape in
    // esp32sim-s31-fixtures7.spec.js).
    const { verdict, serial } = await runFixture(page, {
      components: [{
        id: 'board1', type: 'openhw-esp32c61', attrs: { firmware: `/firmware/${USJ_FIXTURE}`, console: 'both' }, x: 100, y: 100,
      }],
      wires: [],
      code: '// fixed IDF firmware (FIXEDBIN esp32c61 usj fixture)',
    }, 'C61_USJ_DONE');
    dumpSerial('c61media-usj-serial.txt', serial);
    console.log('C61MEDIA_USJ_VERDICT', JSON.stringify({
      ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, serial: serial.slice(0, 900),
    }));
    const payloadAt = serial.indexOf('USJ-HELLO-42');
    console.log('C61MEDIA_USJ_PAYLOAD', JSON.stringify({
      present: payloadAt >= 0,
      context: payloadAt >= 0 ? serial.slice(Math.max(0, payloadAt - 40), payloadAt + 60) : null,
    }));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    // Native boot verbatim (engine c61-usj fixture, --boot rom).
    for (const line of ['C61_USJ_READY', 'USJ_PCR_INIT:00000004', 'USJ_PCR:00000005', 'USJ_CONF0:00000001', 'USJ_FREE:1', 'USJ_TXDONE:1', 'USJ_RAW:00000008', 'USJ_DONE', 'C61_USJ_DONE']) {
      expect(serial, `guest token missing: ${line}`).toContain(line);
    }
    // EP1 TX payload merged into serial slot 0 (console=both route).
    expect(serial, 'EP1 payload missing from merged serial').toContain('USJ-HELLO-42');
    await stopPage(page);
  });
});
