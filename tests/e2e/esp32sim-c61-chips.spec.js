import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// ESP32-C61 first browser-evidence wave beyond ROM boot (FE lane,
// 2026-12-15, md 2b981ead + pin 34d06c9c repin-18): GPIO/UART, temp, ADC
// one-shot, LEDC, I2C exact — mirroring the C6/C5 cells. Boot cell lives
// in esp32sim-c61-boot.spec.js (LIVE PASS repin-20: banner to
// SPI_FAST_FLASH_BOOT; was banner to `wait usb download` pre-strap-fix).
//
// Filter: C61_ONLY=probe|probe2|gpio|temp|adc|ledc|i2c (serial, --workers=1).
//
// === COMPILE-PATH AUDIT (2026-12-15, this lane, verbatim) ===
// boards.txt DOES contain esp32c61 in arduino-esp32 3.3.10
// (~/.arduino15/.../3.3.10/boards.txt:991 `esp32c61.name=ESP32C61 Dev
// Module`, :992 `esp32c61.hide=true`, :1013 build.mcu=esp32c61,
// :1025 partitions=default, variants/esp32c61/pins_arduino.h present) —
// contrary to the boards-registry/simulatorConstants "no esp32c61 board"
// notes (those greps missed the hide=true row). BUT the compile still
// cannot produce a merged.bin on the pinned 3.3.10 core:
//   backend :5000 POST /api/compile/async fqbn esp32:esp32:esp32c61
//   job 541a2b9a-c76d-465f-b171-f7bfb2e01d74 -> status failed 400:
//   "Invalid value for 'FILENAME': Path
//    '{runtime.tools.esp32c61-libs.path}/bin/bootloader_qio_80m.elf'
//    does not exist." / "Error during build: exit status 2"
//   (identical failure reproduced with local arduino-cli compile).
// Root cause: the esp32c61-libs tool package does not exist in 3.3.10 —
// no esp32c61-libs entry in package_esp32_index.json and no
// ~/.arduino15/packages/esp32/tools/esp32c61-libs/ dir (c3/c5/c6/h2 libs
// dirs all present). Control: identical hello compiled via the same
// backend API for esp32:esp32:esp32c6 -> status done (job
// b8e972aa-87a7-4403-b304-6222abd74a7a). The FQBN resolves (hidden board
// is compilable-by-FQBN); the merged-image step dies on the missing
// bootloader_qio_80m.elf. The esp32c61-libs tool package is UNPUBLISHED
// in every published core thru 4.0.0 (fqbn lane 20b9451c/a249e3f0;
// simulatorConstants.js:96-107) — re-probed verbatim 2026-12-15:
// backend job 69e0e4c8-dc2c-4bb9-8a61-43db9b65af83 failed 400, same
// missing bootloader_qio_80m.elf, exit status 2. The UI resolver no
// longer falls back to arduino_uno: hardwareUtils.js:121-122 returns
// the 'unsupported:esp32c61:no-arduino-compile' sentinel for esp32c61.
// Guest cells below therefore feature-detect in order:
// (1) bridge seam probe, (2) direct backend compile probe with the
// explicit FQBN, (3) only if both pass, the mirrored guest run with a
// post-run __openhwLastCompilePayload.fqbn guard. Today (2) fails
// verbatim -> skip-with-reason, never a fake pass.
//
// === STRAP FIX (repin-20, pin b2bf0d9f, engine f7561a04) ===
// GPIO_STRAP at GPIO+0x0 is now seeded 0xf from pad levels, so the eco3
// ROM decodes boot:0xf SPI_FAST_FLASH_BOOT (native: then loops in
// SPI_init with no bootloader in flash). The probe below asserts the SPI
// token + absence of the USB_BOOT lines in BOTH romSerial and the
// C6-flash strap-probe serial; following lines are logged verbatim
// (flashSerial slice widened) but not asserted — with the C6 zigbee
// flash stimulus the 2nd-stage lines will differ from a real C61 app
// boot, which still needs the unpublished esp32c61-libs bootloader.
// The finding below is the pre-fix record on pin 34d06c9c.
//
// === WAVE-2 AUDIT (2026-12-15, pin 5bf4cf95 repin-22; probe2 cell) ===
// FIXEDBIN route: NONE exists for C61 apps. FE public/firmware carries
// only esp32c61_rev100_rom.elf; the engine esp32c61 crate has no
// firmware dir and no *.bin anywhere (find *c61*.bin in the engine
// tree: empty). With esp32c61-libs unpublished there is no C61
// bootloader to build a merged fixture from, so no FIXEDBIN guest
// cell can run on any pin — the ROM loops in SPI_init after the SPI
// token (probe Node-verified on 5bf4cf95: ROM-only and ROM+C6-flash
// both stop after boot:0xf, no post-token lines). Bridge-probe seams
// (probe2 below, Node-probed rc values asserted in-page; staging rc
// is ABI-level evidence, NOT guest proof — matrix credit still needs
// guest cells): i2c_set/regfile/nack rc0 (bus0/1), i2c_slave_write
// rc1 (classic-only refusal), spi_set host2/3 rc0 host1 rc1 +
// spi_dc_set/spi_slave_set rc0, adc_set table + adc_get pin2
// sentinel "-1" strings, pwm idle -1/-1, gpio_take idle 0,
// touch_set rc1 (no touch on C61), i2s_pcm/feed rc4 refused
// pre-config + i2s_take idle 0, rmt_take idle 0, usb_host_peer_attach
// rc-1 (Serial/JTAG is device-side; no host-peer seam). Absent
// exports (logged, not asserted): bridge_uart_set, bridge_sha,
// bridge_crypto, bridge_aes, bridge_efuse, bridge_sleep — UART RX,
// SHA/ECC, efuse (flash-enc/secboot), sleep, timers/WDT and ETM have
// no bridge seam; engine models exist natively (sha_dma/ecc/i2s
// register tests, sleep.rs, ETM C6 layout, 1 timer/group per
// C61-DELTA.md:50) but row credit requires guest cells. AES·SHA·RSA
// row: C61 silicon is SHA+ECC+ECDSA with NO AES/RSA (soc_caps absent
// per C61-DELTA.md:43) — a guest SHA cell is what the shared row
// would need; nothing here flips it. PSRAM: new_bridge(psramMb=16)
// constructs @160MHz, but param acceptance is not presence (runner
// registers psramMb=0 bare module) — no presence claim. SD-over-SPI
// has no cell yet (guest-only, compile-gated like the rest).
// LIVE (2026-12-15, pin 5bf4cf95, preview :5553 served sha verified):
// probe2 PASS (C61_ONLY=probe2, 1 passed/7 skipped) — C61CHIP_PROBE2
// verbatim: bridge @160MHz, psram16 construct non-null @160MHz,
// adcRcNeg {0:1,6:1}, adcGet {pin1:"0",pin2:"-1"}, i2c {bus0:0,bus1:0,
// regfile:0,nack:0,slaveWrite:1}, spi {host1:1,host2:0,host3:0,
// dcSet:0,slaveSet:0}, pwmIdle25 {-1,-1}, gpioTakeIdle 0, touchRc 1,
// i2s {pcm:4,feed:4,take:0}, rmtTake 0, usbHostPeerAttach -1,
// exportsPresent uart/sha/crypto/aes/efuse/sleep all false.
// Wave-1 probe regression PASS same pin/session.
//
// === STRAP / APP-BOOT FINDING (pre-fix record, Node probe on pin 34d06c9c) ===
// Even with a valid merged flash image present, the C61 eco3 ROM does
// not boot it under the pinned engine:
//   C61 ROM-only and ROM+C6-merged-flash (kind5 rc=0, 4 MiB):
//     ESP-ROM:esp32c61-eco3-20250228 / Build:Feb 28 2025 /
//     rst:0x1 (POWERON),boot:0x0 (USB_BOOT) / wait usb download
//   C6 control, same merged.bin into esp32c6:
//     boot:0xf (SPI_FAST_FLASH_BOOT) -> entry 0x4086b910 -> BOOT_C61
// Pinpoint (engine-side follow-up, NOT edited from this lane): the C61
// factory arm in wasm/src/lib.rs (MachineKind::C61) never calls
// set_strap, so Gpio keeps its default strap 0x0f (esp-periph/src/
// gpio.rs:93; strap reg readback :304). The C6 ROM decodes 0x0f as
// SPI_FAST_FLASH_BOOT; the C61 eco3 ROM decodes the same value as
// USB_BOOT (boot:0x0). Precedent: the S31 factory arm calls
// set_strap(0x10) (lib.rs S31 branch). App cells will fail identically
// at the strap until the engine sets the C61 SPI-boot strap (and a
// repin lands) — on top of the missing esp32c61-libs compile tool.
//
// === BRIDGE SEAM TRUTH (Node probe, pin 34d06c9c; re-probed in-page) ===
// esp32sim_new_bridge('esp32c61',4,0) non-null, cpuHz=160000000
// (esp32c61/src/periph.rs:18 CPU_HZ). temp_set(37500) rc=0 — TSENS
// model exists (esp32c61/src/soc.rs:390-412 TSENS_CTRL 0x6000e058,
// 37.5C -> raw8 132, guest degree 37.x, same 0.4386/-20.52 triple as
// C6 soc.rs:382-389). adc_set rc=0 pins {1,3,4,5}, rc=1 pins {0,2,6,16}
// (soc.rs:300 adc_set_raw matches!(pin,1|3|4|5); SarAdc::new_c61
// esp-periph/sar_adc.rs:161; ADC1 ch0=GPIO1 per soc/esp32c61
// adc_channel.h:8-11, C61-DELTA.md:53). i2c_set(bus0,0x68) rc=0.
// pwm_hz/duty idle -1/-1 (exports present; LedcLayout::C6
// periph.rs:861, pwm_output soc.rs:337). gpio_set(5,HIGH) rc=0 ->
// gpio_get(5)=1; LOW -> 0; gpio_get(99)=-1.
//
// LIVE RUN (2026-12-15, FE md 2b981ead, pin 34d06c9c, fresh build 62s,
// own preview :5551 served sha256 34d06c9cfd349532... verified, serial
// --workers=1 per C61_ONLY filter, software-GL env; launch gates per
// run MemAvailable >=4096MiB x2 + load1 <=12 + PSI full avg10 0.00 —
// waits taken when sibling lanes pushed load1 to 13-16 / MemAvailable
// into the 2048-4096 band):
//   probe       PASS (1 passed/6 skipped, 30.7s): shaOk, bridge
//     1998720 @160000000, tempRc=0, adcRc {1,3,4,5:0, 2:1}, i2cRc68=0,
//     pwmIdle16 -1/-1, ROM lines verbatim, flashLoadRc=0 with the same
//     USB_BOOT stop in the flash-boot serial (strap probe).
//   gpio        seam PASS (gpioSeq setHi0/getHi1/setLo0/getLo0/get99-1/
//     release0); guest SKIP — compile job f1b69dc1 failed 400 verbatim
//     esptool elf2image bootloader_qio_80m.elf missing.
//   temp/adc/ledc/i2c SKIP at the same compile gate (jobs be3a42fc /
//     905eba5e / c906646b / 0020498e, all status failed 400, identical
//     errorSnippet); bridge seam probes in those runs logged rc0 for
//     temp_set/adc_set[1]/pwm-idle/i2c_set before the skip. Guest
//     bodies are complete C6/C5 mirrors and un-skip when the three
//     blockers (esp32c61-libs in pinned core, BOARD_FQBN flip, C61
//     strap fix + repin) land.
//
// Pins (arduino-esp32 3.3.10 variants/esp32c61/pins_arduino.h):
// TX11 RX10, SDA23 SCL22, SS25 MOSI26 MISO27 SCK28, A0..A3 = 0..3,
// PIN_RGB_LED 8. LEDC is GPIO-matrix routed (LedcLayout::C6); the
// guest LEDC cell keeps the C6 buzzer mirror pin GPIO16.

const HERE = dirname(fileURLToPath(import.meta.url));
const PINNED_WASM_SHA256 = (() => {
  try {
    const src = readFileSync(join(HERE, 'esp32sim-chips.spec.js'), 'utf8');
    const m = /PINNED_WASM_SHA256\s*=\s*'([0-9a-f]{64})'/.exec(src);
    return m ? m[1] : '';
  } catch { return ''; }
})();

const ONLY = process.env.C61_ONLY || '';
const on = (g) => !ONLY || ONLY === g;
const C61_FQBN = 'esp32:esp32:esp32c61';
const ROM_LINES = [
  'ESP-ROM:esp32c61-eco3-20250228',
  'Build:Feb 28 2025',
  'rst:0x1 (POWERON),boot:0xf (SPI_FAST_FLASH_BOOT)',
];
const ROM_ABSENT = ['boot:0x0 (USB_BOOT)', 'wait usb download'];

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('C61CHIP_PAGEERROR:', String(e.message || e).slice(0, 400)));
  page.on('console', (m) => {
    const t = m.text();
    if (/Esp32ScRunner|esp32sim|Error|error|abort|Aborted/i.test(t)) console.log('C61CHIP_CONSOLE:', t.slice(0, 350));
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

// In-page bridge seam probe (temp-chips/ledc-chips shape): sha256 of the
// served wasm, bridge construction for board arg esp32c61, and every
// host seam this wave needs. With rom=true also boots the rev100 ROM
// (kind0) and re-boots with a committed C6 merged flash loaded kind5
// (strap probe: ROM must now take SPI_FAST_FLASH_BOOT under the pinned
// engine — repin-20 strap fix, see header; the C6 bin is a strap
// stimulus, never claimed as C61 app firmware).
async function bridgeProbe(page, { rom = false } = {}) {
  const r = await page.evaluate(async (wantRom) => {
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
    const out = {
      digest,
      hasTemp: typeof w.esp32sim_bridge_temp_set === 'function',
      hasAdc: typeof w.esp32sim_bridge_adc_set === 'function',
      hasI2c: typeof w.esp32sim_bridge_i2c_set === 'function',
      hasPwmHz: typeof w.esp32sim_bridge_pwm_hz === 'function',
      hasPwmDuty: typeof w.esp32sim_bridge_pwm_duty === 'function',
      hasGpioSet: typeof w.esp32sim_bridge_gpio_set === 'function',
      hasGpioGet: typeof w.esp32sim_bridge_gpio_get === 'function',
      hasGpioRelease: typeof w.esp32sim_bridge_gpio_release === 'function',
      bridge: null, cpuHz: 0, tempRc: null, adcRc: {}, i2cRc68: null,
      pwmIdle16: null, gpioSeq: null, romSerial: '', flashSerial: '',
    };
    const newBridge = () => Number(withText('esp32c61', (p, n) => w.esp32sim_new_bridge(p, n, 4, 0))) || 0;
    const del = (emu) => { if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } } };
    const drain = (emu, iters, stopAt) => {
      let serial = '';
      let extra = -1;
      const dec = new TextDecoder();
      for (let i = 0; i < iters; i++) {
        w.esp32sim_run(emu, 1_000_000, Date.now());
        const n = Number(w.esp32sim_out_take(emu)) || 0;
        for (let k = 0; k < n; k++) {
          const kind = Number(w.esp32sim_out_kind(emu, k)) || 0;
          const p = Number(w.esp32sim_out_ptr(emu, k)) || 0;
          const len = Number(w.esp32sim_out_len(emu, k)) || 0;
          if (kind !== 1 || !len) continue;
          try {
            const msg = JSON.parse(dec.decode(new Uint8Array(w.memory.buffer, p, len)));
            if (msg && msg.t === 'serial' && typeof msg.data === 'string') serial += msg.data;
          } catch { /* malformed row */ }
        }
        // Post-token capture: keep running 10 slices past the stop token
        // so whatever follows SPI_FAST_FLASH_BOOT (2nd-stage lines or an
        // SPI_init loop) is in the returned serial verbatim.
        if (stopAt && serial.includes(stopAt)) {
          if (extra < 0) extra = i;
          else if (i - extra >= 10) break;
        }
      }
      return serial;
    };
    let emu = newBridge();
    out.bridge = emu || null;
    if (!emu) return out;
    out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
    if (out.hasTemp) out.tempRc = Number(w.esp32sim_bridge_temp_set(emu, 37500));
    if (out.hasAdc) for (const pin of [1, 3, 4, 5, 2]) out.adcRc[String(pin)] = Number(w.esp32sim_bridge_adc_set(emu, pin, 2048));
    if (out.hasI2c) out.i2cRc68 = Number(withBytes(new Uint8Array(32).fill(0xff), (p, n) => w.esp32sim_bridge_i2c_set(emu, 0, 0x68, p, n)));
    if (out.hasPwmHz && out.hasPwmDuty) {
      out.pwmIdle16 = { hz: Number(w.esp32sim_bridge_pwm_hz(emu, 16)), duty: Number(w.esp32sim_bridge_pwm_duty(emu, 16)) };
    }
    if (out.hasGpioSet && out.hasGpioGet) {
      const seq = {
        setHi: Number(w.esp32sim_bridge_gpio_set(emu, 5, 1)), getHi: Number(w.esp32sim_bridge_gpio_get(emu, 5)),
        setLo: Number(w.esp32sim_bridge_gpio_set(emu, 5, 0)), getLo: Number(w.esp32sim_bridge_gpio_get(emu, 5)),
        get99: Number(w.esp32sim_bridge_gpio_get(emu, 99)), release: null,
      };
      if (out.hasGpioRelease) seq.release = Number(w.esp32sim_bridge_gpio_release(emu, 5));
      out.gpioSeq = seq;
    }
    del(emu);
    if (wantRom) {
      const rom = new Uint8Array(await (await fetch('/firmware/esp32c61_rev100_rom.elf')).arrayBuffer());
      emu = newBridge();
      if (emu) {
        withBytes(rom, (p, n) => w.esp32sim_load(emu, 0, p, n));
        w.esp32sim_boot(emu, 0);
        out.romSerial = drain(emu, 60, 'SPI_FAST_FLASH_BOOT');
        del(emu);
      }
      // Strap probe: committed C6 merged flash (660K zigbee-switch bin)
      // loaded kind5 under the C61 ROM. Repin-20 engine takes
      // SPI_FAST_FLASH_BOOT and flash-boots (following lines captured
      // verbatim; C6 stimulus, never claimed as C61 app firmware).
      emu = newBridge();
      if (emu) {
        withBytes(rom, (p, n) => w.esp32sim_load(emu, 0, p, n));
        const flash = new Uint8Array(await (await fetch('/firmware/esp32sc-c6-zigbee-switch.bin')).arrayBuffer());
        out.flashLen = flash.length;
        out.flashLoadRc = Number(withBytes(flash, (p, n) => w.esp32sim_load(emu, 5, p, n)));
        w.esp32sim_boot(emu, 0);
        out.flashSerial = drain(emu, 60, 'SPI_FAST_FLASH_BOOT');
        del(emu);
      }
    }
    return out;
  }, rom);
  console.log('C61CHIP_BRIDGE_PROBE', JSON.stringify({
    shaOk: r.digest === PINNED_WASM_SHA256, bridge: r.bridge, cpuHz: r.cpuHz,
    tempRc: r.tempRc, adcRc: r.adcRc, i2cRc68: r.i2cRc68, pwmIdle16: r.pwmIdle16,
    gpioSeq: r.gpioSeq, flashLen: r.flashLen, flashLoadRc: r.flashLoadRc,
    romSerial: String(r.romSerial || '').slice(0, 900),
    flashSerial: String(r.flashSerial || '').slice(0, 900),
  }));
  expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
  expect(r.digest).toBe(PINNED_WASM_SHA256);
  return r;
}

function seamSkipReason(r) {
  return `pinned wasm bridge seam missing/misbehaving for esp32c61: bridge=${r.bridge} cpuHz=${r.cpuHz} tempRc=${r.tempRc} adcRc=${JSON.stringify(r.adcRc)} i2cRc68=${r.i2cRc68} hasTemp=${r.hasTemp} hasAdc=${r.hasAdc} hasI2c=${r.hasI2c} hasPwm=${r.hasPwmHz}/${r.hasPwmDuty} hasGpio=${r.hasGpioSet}/${r.hasGpioGet} — guest cell not run (no fake pass)`;
}

// Direct backend compile probe with the explicit FQBN (H2-BLE-probe
// shape from esp32sim-chips.spec.js): POST /api/compile/async on :5000,
// poll the job. Returns {stage, artifacts?, errorSnippet}.
async function compileProbe(page, cellKey, code) {
  const r = await page.evaluate(async ({ code, fqbn, cellKey }) => {
    const base = 'http://localhost:5000/api';
    const start = await (await fetch(base + '/compile/async', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, files: [], fqbn, board: 'board1', sketchName: 'c61' + cellKey, target: 'esp32c61', artifacts: ['bin', 'elf'] }),
    })).json();
    if (!start?.jobId) return { stage: 'start-failed', start: JSON.stringify(start).slice(0, 400) };
    for (let i = 0; i < 45; i++) {
      await new Promise((s) => setTimeout(s, 2000));
      const job = await (await fetch(base + '/compile/jobs/' + start.jobId)).json().catch(() => ({}));
      if (job.status === 'done') {
        return { stage: 'done', jobId: start.jobId, artifacts: job.result?.artifacts ? Object.keys(job.result.artifacts) : [] };
      }
      if (job.status === 'failed' || job.error) {
        const det = job.error?.details || job.error?.error || JSON.stringify(job.error || job);
        return { stage: 'failed', jobId: start.jobId, httpStatus: job.httpStatus ?? null, errorSnippet: String(det).slice(0, 500) };
      }
    }
    return { stage: 'timeout', jobId: start.jobId };
  }, { code, fqbn: C61_FQBN, cellKey });
  console.log(`C61CHIP_COMPILE_${cellKey.toUpperCase()}`, JSON.stringify(r).slice(0, 900));
  return r;
}

function compileSkipReason(cellKey, r) {
  return `C61 guest cell BLOCKED at compile path (cell=${cellKey}): backend compile fqbn=${C61_FQBN} stage=${r.stage} job=${r.jobId} httpStatus=${r.httpStatus ?? '-'} error="${r.errorSnippet || r.start || ''}" — arduino-esp32 3.3.10 boards.txt:991-992 has esp32c61 (hide=true) but the esp32c61-libs tool package is unpublished thru core 4.0.0 (fqbn lane 20b9451c/a249e3f0; simulatorConstants.js:96-107), so no bootloader_qio_80m.elf / merged.bin can be produced; the UI resolver returns the 'unsupported:esp32c61:no-arduino-compile' sentinel (hardwareUtils.js:121-122), not a fallback compile. The strap is fixed on repin-20 (SPI_FAST_FLASH_BOOT), but with no valid C61 bootloader/app flash the ROM loops in SPI_init — app boot stays blocked upstream. Guest cell not run (no fake pass); un-skips when esp32c61-libs publishes in a pinned core + BOARD_FQBN flip land.`;
}

async function runOnce(page, cfg, opts, tag) {
  const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), cfg);
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate((o) => window.OpenHWE2E.run(o), opts);
  console.log(`${tag}_VERDICT`, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    lines: verdict.serialLines, tail: String(verdict.serial || '').slice(-700),
  }).slice(0, 1800));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  return verdict;
}

async function stopPage(page) {
  await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
  await page.waitForTimeout(1500);
}

const customOf = (v, id) => {
  const t = (v.telemetry || []).find((x) => String(x.id) === String(id));
  return t?.details?.custom || t?.details?.metrics?.custom || {};
};
const isLit = (c) => Boolean(c.glow)
  || Number(c.brightness ?? 0) > 0
  || parseFloat(String(c.current ?? '0')) > 0
  || /^(dim|on|bright|lit)$/i.test(String(c.status || ''));

// Post-run FQBN guard (guest paths only): the UI compile must have used
// esp32:esp32:esp32c61. Without BOARD_FQBN.esp32c61 the UI resolver
// returns the unsupported sentinel instead of compiling — that path
// absence skip-converts with the actual fqbn named, never asserts on
// the wrong binary.
async function fqbnGuard(page, tag) {
  const probe = await page.evaluate(() => window.__openhwLastCompilePayload || null);
  console.log(`${tag}_FQBN`, JSON.stringify({ fqbn: probe?.fqbn, artifacts: probe?.artifacts }));
  if (probe?.fqbn !== C61_FQBN) {
    test.skip(true, `${tag}: UI compile fqbn=${probe?.fqbn ?? 'null'} != ${C61_FQBN} (BOARD_FQBN.esp32c61 absent in simulatorConstants — UI took the unsupported-sentinel path, not an esp32c61 compile); guest asserts not claimed`);
  }
  expect(probe?.artifacts).toContain('bin');
}

test.describe('esp32sim C61 chips wave (probe + GPIO/UART/temp/ADC/LEDC/I2C)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('probe: bridge constructs esp32c61 @160MHz, temp/adc seams rc0, ROM banner + SPI_FAST_FLASH_BOOT strap (flash loaded)', async ({ page }) => {
    test.skip(!on('probe'), 'C61_ONLY filter');
    const r = await bridgeProbe(page, { rom: true });
    expect(r.bridge, 'esp32sim_new_bridge(esp32c61) null — pin predates the C61 factory arms').toBeTruthy();
    expect(r.cpuHz).toBe(160000000);
    expect(r.hasTemp).toBe(true);
    expect(r.tempRc).toBe(0);
    expect(r.hasAdc).toBe(true);
    // Engine accept set esp32c61/src/soc.rs:300 matches!(pin, 1|3|4|5).
    for (const pin of ['1', '3', '4', '5']) expect(r.adcRc[pin], `adc_set pin ${pin}`).toBe(0);
    expect(r.adcRc['2'], 'adc_set pin 2 must be refused (not a C61 ADC1 pad)').not.toBe(0);
    expect(r.hasI2c).toBe(true);
    expect(r.i2cRc68).toBe(0);
    expect(r.hasPwmHz).toBe(true);
    expect(r.hasPwmDuty).toBe(true);
    expect(r.pwmIdle16).toEqual({ hz: -1, duty: -1 });
    // ROM-only boot lines (mirrors esp32sim-c61-boot.spec.js asserts).
    for (const line of ROM_LINES) expect(String(r.romSerial || '')).toContain(line);
    for (const line of ROM_ABSENT) expect(String(r.romSerial || '')).not.toContain(line);
    // Strap probe (repin-20 fix): C6 merged flash present (kind5 rc=0) and
    // the C61 ROM now takes SPI_FAST_FLASH_BOOT — USB_BOOT lines absent.
    // Following lines (2nd-stage/SPI_init loop) are logged verbatim in
    // C61CHIP_BRIDGE_PROBE.flashSerial, not asserted beyond the token.
    expect(r.flashLoadRc).toBe(0);
    expect(String(r.flashSerial || '')).toContain('ESP-ROM:esp32c61-eco3-20250228');
    expect(String(r.flashSerial || '')).toContain('boot:0xf (SPI_FAST_FLASH_BOOT)');
    for (const line of ROM_ABSENT) expect(String(r.flashSerial || '')).not.toContain(line);
  });

  test('probe2: per-peripheral bridge seams audit (i2c/spi/i2s/adc-get/touch/usb-host/export presence)', async ({ page }) => {
    test.skip(!on('probe2'), 'C61_ONLY filter');
    // Wave-2 audit cell (header block): every rc below was Node-probed
    // on pin 5bf4cf95 before authoring. Staging/seam rcs are ABI-level
    // evidence only — no guest/matrix credit is claimed from them.
    // Absent exports are logged (uart/sha/crypto/aes/efuse/sleep have
    // no bridge seam) but not asserted absent.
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
      const newBridge = (flashMb, psramMb) => Number(withText('esp32c61', (p, n) => w.esp32sim_new_bridge(p, n, flashMb, psramMb))) || 0;
      const del = (emu) => { if (emu && typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } } };
      const NAMES = ['esp32sim_bridge_temp_set', 'esp32sim_bridge_adc_set', 'esp32sim_bridge_adc_get',
        'esp32sim_bridge_i2c_set', 'esp32sim_bridge_i2c_regfile_set', 'esp32sim_bridge_i2c_nack',
        'esp32sim_bridge_i2c_slave_write', 'esp32sim_bridge_spi_set', 'esp32sim_bridge_spi_dc_set',
        'esp32sim_bridge_spi_slave_set', 'esp32sim_bridge_spi_take', 'esp32sim_bridge_pwm_hz',
        'esp32sim_bridge_pwm_duty', 'esp32sim_bridge_gpio_set', 'esp32sim_bridge_gpio_get',
        'esp32sim_bridge_gpio_take', 'esp32sim_bridge_gpio_release', 'esp32sim_bridge_touch_set',
        'esp32sim_bridge_i2s_pcm', 'esp32sim_bridge_i2s_feed', 'esp32sim_bridge_i2s_take',
        'esp32sim_bridge_rmt_take', 'esp32sim_bridge_usb_host_peer_attach', 'esp32sim_in_text',
        'esp32sim_bridge_uart_set', 'esp32sim_bridge_sha', 'esp32sim_bridge_crypto',
        'esp32sim_bridge_aes', 'esp32sim_bridge_efuse', 'esp32sim_bridge_sleep'];
      const exportsPresent = {};
      for (const n of NAMES) exportsPresent[n] = typeof w[n] === 'function';
      const out = { digest, exportsPresent, bridge: null, cpuHz: 0, psram16Bridge: null, psram16CpuHz: 0 };
      let emu = newBridge(4, 0);
      out.bridge = emu || null;
      if (!emu) return out;
      out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
      const ff = new Uint8Array(32).fill(0xff);
      out.adcRcNeg = {};
      for (const pin of [0, 6]) out.adcRcNeg[String(pin)] = Number(w.esp32sim_bridge_adc_set(emu, pin, 2048));
      // adc_get returns i64 (BigInt in JS) — String() it in-page.
      out.adcGet = {
        pin1: String(w.esp32sim_bridge_adc_get(emu, 1)),
        pin2: String(w.esp32sim_bridge_adc_get(emu, 2)),
      };
      out.i2c = {
        bus0: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_i2c_set(emu, 0, 0x68, p, n))),
        bus1: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_i2c_set(emu, 1, 0x68, p, n))),
        regfile: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_i2c_regfile_set(emu, 0, 0x68, 1, p, n))),
        nack: Number(w.esp32sim_bridge_i2c_nack(emu, 0, 0x68, 1)),
        slaveWrite: Number(withBytes(new Uint8Array([1, 2, 3]), (p, n) => w.esp32sim_bridge_i2c_slave_write(emu, 0, 0x50, p, n))),
      };
      out.spi = {
        host1: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_spi_set(emu, 1, p, n))),
        host2: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_spi_set(emu, 2, p, n))),
        host3: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_spi_set(emu, 3, p, n))),
        dcSet: Number(w.esp32sim_bridge_spi_dc_set(emu, 2, 25, 26)),
        slaveSet: Number(withBytes(ff, (p, n) => w.esp32sim_bridge_spi_slave_set(emu, 2, 25, 0, p, n))),
      };
      out.pwmIdle25 = { hz: Number(w.esp32sim_bridge_pwm_hz(emu, 25)), duty: Number(w.esp32sim_bridge_pwm_duty(emu, 25)) };
      out.gpioTakeIdle = Number(withBytes(new Uint8Array(64), (p, n) => w.esp32sim_bridge_gpio_take(emu, p, 4)));
      out.touchRc = Number(w.esp32sim_bridge_touch_set(emu, 1, 1));
      out.i2s = {
        pcmPort0: Number(withBytes(new Uint8Array(16), (p, n) => w.esp32sim_bridge_i2s_pcm(emu, 0, p, n))),
        feedPort0: Number(withBytes(new Uint8Array(16), (p, n) => w.esp32sim_bridge_i2s_feed(emu, 0, p, n))),
        takePort0: Number(withBytes(new Uint8Array(64), (p, n) => w.esp32sim_bridge_i2s_take(emu, 0, p, n))),
      };
      out.rmtTake = Number(withBytes(new Uint8Array(64), (p, n) => w.esp32sim_bridge_rmt_take(emu, p, n)));
      out.usbHostPeerAttach = Number(w.esp32sim_bridge_usb_host_peer_attach(emu, 0x303a, 0x1001, 64, 0));
      del(emu);
      // PSRAM construct audit: param acceptance only (see header).
      emu = newBridge(4, 16);
      out.psram16Bridge = emu || null;
      out.psram16CpuHz = emu ? Number(w.esp32sim_cpu_hz(emu)) || 0 : 0;
      del(emu);
      return out;
    });
    console.log('C61CHIP_PROBE2', JSON.stringify(r));
    expect(PINNED_WASM_SHA256, 'PINNED_WASM_SHA256 parse from esp32sim-chips.spec.js').toMatch(/^[0-9a-f]{64}$/);
    expect(r.digest).toBe(PINNED_WASM_SHA256);
    expect(r.bridge).toBeTruthy();
    expect(r.cpuHz).toBe(160000000);
    // Present exports (Node-probed on 5bf4cf95); absent ones logged in
    // C61CHIP_PROBE2.exportsPresent (uart/sha/crypto/aes/efuse/sleep).
    for (const n of ['esp32sim_bridge_adc_get', 'esp32sim_bridge_i2c_regfile_set',
      'esp32sim_bridge_i2c_nack', 'esp32sim_bridge_i2c_slave_write', 'esp32sim_bridge_spi_set',
      'esp32sim_bridge_spi_dc_set', 'esp32sim_bridge_spi_slave_set', 'esp32sim_bridge_touch_set',
      'esp32sim_bridge_i2s_pcm', 'esp32sim_bridge_i2s_feed', 'esp32sim_bridge_i2s_take',
      'esp32sim_bridge_rmt_take', 'esp32sim_bridge_usb_host_peer_attach']) {
      expect(r.exportsPresent[n], `export ${n} missing on pin`).toBe(true);
    }
    expect(r.adcRcNeg).toEqual({ 0: 1, 6: 1 });
    expect(r.adcGet.pin2).toBe('-1');
    expect(r.i2c).toEqual({ bus0: 0, bus1: 0, regfile: 0, nack: 0, slaveWrite: 1 });
    expect(r.spi).toEqual({ host1: 1, host2: 0, host3: 0, dcSet: 0, slaveSet: 0 });
    expect(r.pwmIdle25).toEqual({ hz: -1, duty: -1 });
    expect(r.gpioTakeIdle).toBe(0);
    expect(r.touchRc).toBe(1);
    expect(r.i2s).toEqual({ pcmPort0: 4, feedPort0: 4, takePort0: 0 });
    expect(r.rmtTake).toBe(0);
    expect(r.usbHostPeerAttach).toBe(-1);
    // Construct-with-psram-param audit only — NOT a PSRAM presence claim.
    expect(r.psram16Bridge).toBeTruthy();
    expect(r.psram16CpuHz).toBe(160000000);
  });

  // --- GPIO/UART ---
  const GPIO_CODE = [
    'void setup(){Serial.begin(115200);pinMode(5,OUTPUT);digitalWrite(5,HIGH);Serial.println("BOOT_C61");Serial.println("GPIO_READY");}',
    'void loop(){Serial.print("TICK ");Serial.println(millis());delay(1000);}',
  ].join('\n');

  test('gpio-via-bridge: host input seam gpio_set/gpio_get/release on esp32c61 (no app firmware)', async ({ page }) => {
    test.skip(!on('gpio'), 'C61_ONLY filter');
    // Bridge-direct cell (no guest app needed): the host-drive seam the
    // runner uses for wired inputs (esp32sim_bridge_gpio_set). C6 guest
    // GPIO-toggle truth needs app boot (blocked, next test).
    const r = await bridgeProbe(page, { rom: false });
    expect(r.bridge).toBeTruthy();
    expect(r.cpuHz).toBe(160000000);
    expect(r.hasGpioSet).toBe(true);
    expect(r.hasGpioGet).toBe(true);
    expect(r.gpioSeq).toBeTruthy();
    expect(r.gpioSeq.setHi).toBe(0);
    expect(r.gpioSeq.getHi & 1).toBe(1);
    expect(r.gpioSeq.setLo).toBe(0);
    expect(r.gpioSeq.getLo & 1).toBe(0);
    expect(r.gpioSeq.get99).toBe(-1);
    expect(r.gpioSeq.release).toBe(0);
  });

  test('openhw-esp32c61 GPIO5 LED + UART boot tokens (C6 mirror, compile-gated)', async ({ page }) => {
    test.skip(!on('gpio'), 'C61_ONLY filter');
    const r = await bridgeProbe(page, { rom: false });
    test.skip(!r.bridge || !r.hasGpioSet, seamSkipReason(r));
    const cp = await compileProbe(page, 'gpio', GPIO_CODE);
    test.skip(cp.stage !== 'done', compileSkipReason('gpio', cp));
    const verdict = await runOnce(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c61', attrs: {}, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: {}, x: 430, y: 90 },
      ],
      wires: [
        { from: 'board1:GPIO5', to: 'led1:A' }, { from: 'board1:GND.1', to: 'led1:K' },
      ],
      code: GPIO_CODE,
    }, { forMs: 120000, selectTelemetry: ['led1'], serialNeedle: 'GPIO_READY' }, 'C61CHIP_GPIO');
    const serial = String(verdict.serial || '');
    expect(serial).toContain('BOOT_C61');
    expect(serial).toContain('GPIO_READY');
    expect(serial).toMatch(/TICK \d+/);
    expect(isLit(customOf(verdict, 'led1'))).toBe(true);
    await fqbnGuard(page, 'C61CHIP_GPIO');
    await stopPage(page);
  });

  // --- Temp (mirror esp32sim-temp-chips.spec.js c6 cell) ---
  const TEMP_CODE = [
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

  test('openhw-esp32c61 temperatureRead() tracks board tempC=37.5 (compile-gated)', async ({ page }) => {
    test.skip(!on('temp'), 'C61_ONLY filter');
    const r = await bridgeProbe(page, { rom: false });
    test.skip(!r.hasTemp || !r.bridge || r.tempRc !== 0, seamSkipReason(r));
    const cp = await compileProbe(page, 'temp', TEMP_CODE);
    test.skip(cp.stage !== 'done', compileSkipReason('temp', cp));
    const setup = await page.evaluate(({ code }) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'board1', type: 'openhw-esp32c61', attrs: { tempC: '37.5' }, x: 100, y: 100 }],
      wires: [],
      code,
    }), { code: TEMP_CODE });
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, selectTelemetry: [], serialNeedle: 'TEMP_C:', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    const snapTail = await page.evaluate(() => {
      try { return String(window.OpenHWE2E.snapshot()?.serialText || ''); } catch { return ''; }
    }).catch(() => '');
    const serial = (verdict.serial || '') + '\n' + snapTail;
    const vals = [...serial.matchAll(/TEMP_C:(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
    console.log('C61CHIP_TEMP values:', JSON.stringify(vals.slice(0, 12)));
    // Engine TSENS conversion soc.rs:390-412: 37.5C -> raw8 132 -> 37.x.
    expect(vals.length).toBeGreaterThan(0);
    expect(vals.some((v) => Math.abs(v - 37.5) <= 1.0)).toBe(true);
    await fqbnGuard(page, 'C61CHIP_TEMP');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  // --- ADC one-shot (mirror esp32sim-adc-cont.spec.js oneshot shape) ---
  const ADC_CODE = [
    'void setup(){Serial.begin(115200);Serial.println("ADCSHOT_READY");analogReadResolution(12);}',
    'void loop(){int v=analogRead(1);Serial.print("ONESHOT_VAL:");Serial.println(v);delay(500);}',
  ].join('\n');

  test('openhw-esp32c61 ADC one-shot analogRead(GPIO1) tracks mid-rail pot (compile-gated)', async ({ page }) => {
    test.skip(!on('adc'), 'C61_ONLY filter');
    const r = await bridgeProbe(page, { rom: false });
    test.skip(!r.hasAdc || !r.bridge || r.adcRc['1'] !== 0, seamSkipReason(r));
    const cp = await compileProbe(page, 'adc', ADC_CODE);
    test.skip(cp.stage !== 'done', compileSkipReason('adc', cp));
    // GPIO1 = ADC1 CH0 (soc/esp32c61 adc_channel.h:8-11); register
    // adcPins [1,3,4,5] (soc.rs:300). Pot wiper mid-rail -> mid code.
    const verdict = await runOnce(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c61', attrs: {}, x: 100, y: 100 },
        { id: 'pot1', type: 'openhw-potentiometer', attrs: {}, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO1', to: 'pot1:SIG' },
        { from: 'board1:3V3', to: 'pot1:1' },
        { from: 'board1:GND.1', to: 'pot1:2' },
      ],
      code: ADC_CODE,
    }, { forMs: 120000, selectTelemetry: ['pot1'], serialNeedle: 'ONESHOT_VAL:', telemetryMode: 'detail' }, 'C61CHIP_ADC');
    const snapTail = await page.evaluate(() => {
      try { return String(window.OpenHWE2E.snapshot()?.serialText || ''); } catch { return ''; }
    }).catch(() => '');
    const full = String(verdict.serial || '') + '\n' + snapTail;
    expect(full).toContain('ADCSHOT_READY');
    const vals = [...full.matchAll(/ONESHOT_VAL:(\d+)\r?\n/g)].map((m) => Number(m[1]));
    console.log('C61CHIP_ADC vals:', JSON.stringify(vals.slice(0, 12)));
    expect(vals.length).toBeGreaterThan(0);
    const settled = vals.slice(4);
    expect(settled.length).toBeGreaterThanOrEqual(3);
    for (const v of settled) { expect(v).toBeGreaterThan(800); expect(v).toBeLessThan(3200); }
    await fqbnGuard(page, 'C61CHIP_ADC');
    await stopPage(page);
  });

  // --- LEDC (mirror esp32sim-ledc-chips.spec.js / chips C6 buzzer) ---
  const LEDC_CODE = [
    'void setup(){Serial.begin(115200);delay(200);',
    'Serial.print("C61_LEDC_ATTACH:");Serial.println(ledcAttach(16,1000,8)?1:0);',
    'ledcWrite(16,128);Serial.println("C61_PWM_DONE");}',
    'void loop(){Serial.print("C61_LEDC_DUTY:");Serial.print(ledcRead(16));Serial.print(" HZ:");Serial.println(ledcReadFreq(16));delay(1000);}',
  ].join('\n');

  test('openhw-esp32c61 LEDC GPIO16 1kHz/128 buzzer -> host Buzzing 1000 Hz (compile-gated)', async ({ page }) => {
    test.skip(!on('ledc'), 'C61_ONLY filter');
    const r = await bridgeProbe(page, { rom: false });
    test.skip(!r.hasPwmHz || !r.hasPwmDuty || !r.bridge, seamSkipReason(r));
    expect(r.pwmIdle16).toEqual({ hz: -1, duty: -1 });
    const cp = await compileProbe(page, 'ledc', LEDC_CODE);
    test.skip(cp.stage !== 'done', compileSkipReason('ledc', cp));
    const verdict = await runOnce(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c61', attrs: {}, x: 100, y: 100 },
        { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO16', to: 'bz1:SIG' },
        { from: 'board1:GND.1', to: 'bz1:GND' },
      ],
      code: LEDC_CODE,
    }, { forMs: 120000, selectTelemetry: ['bz1'], serialNeedle: 'PWM_DONE', telemetryMode: 'detail' }, 'C61CHIP_LEDC');
    const snapTail = await page.evaluate(() => {
      try { return String(window.OpenHWE2E.snapshot()?.serialText || ''); } catch { return ''; }
    }).catch(() => '');
    const serial = `${verdict.serial || ''}\n${snapTail}`;
    const bz = customOf(verdict, 'bz1');
    const guestDuty = [...serial.matchAll(/LEDC_DUTY:(\d+) HZ:(\d+)/g)].map((m) => ({ duty: Number(m[1]), hz: Number(m[2]) }));
    console.log('C61CHIP_LEDC', JSON.stringify({ bz, guestDutyFirst: guestDuty.slice(0, 4) }));
    expect(serial).toContain('C61_LEDC_ATTACH:1');
    expect(serial).toContain('C61_PWM_DONE');
    expect(guestDuty.some((s) => s.duty >= 100 && s.duty <= 160 && s.hz >= 900 && s.hz <= 1100)).toBe(true);
    expect(String(bz.status || '')).toBe('Buzzing');
    expect(String(bz.frequency || '')).toContain('1000');
    await fqbnGuard(page, 'C61CHIP_LEDC');
    await stopPage(page);
  });

  // --- I2C exact (mirror esp32sim-i2c-spi-chips.spec.js c5i2c) ---
  // Pins per variants/esp32c61/pins_arduino.h: SDA=23 SCL=22.
  const I2C_CODE = [
    '#include <Wire.h>',
    'uint8_t bcd(int v){return (uint8_t)(((v/10)<<4)|(v%10));}',
    'int unbcd(uint8_t v){return ((v>>4)&0x0F)*10+(v&0x0F);}',
    'void wr(uint8_t r,uint8_t v){Wire.beginTransmission(0x68);Wire.write(r);Wire.write(v);Wire.endTransmission();delay(30);}',
    'void setup(){ Serial.begin(115200); Wire.begin(23,22); delay(150);',
    ' Wire.beginTransmission(0x68); Serial.print("C61_I2C:"); Serial.println(Wire.endTransmission());',
    ' wr(0x01,bcd(34)); wr(0x02,bcd(12)); wr(0x03,bcd(1)); wr(0x04,bcd(15)); wr(0x05,bcd(6)); wr(0x06,bcd(25)); wr(0x00,bcd(50));',
    ' delay(60);',
    ' Wire.beginTransmission(0x68); Wire.write(0x00); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)7);',
    ' int sec=unbcd(Wire.read()&0x7F); int min=unbcd(Wire.read()); int hr=unbcd(Wire.read()&0x3F); int dow=Wire.read(); int day=unbcd(Wire.read()); int mon=unbcd(Wire.read()&0x7F); int yr=unbcd(Wire.read());',
    ' Serial.print("DS3231_SET:20"); Serial.print(yr); Serial.print("/"); Serial.print(mon); Serial.print("/"); Serial.print(day); Serial.print(" "); Serial.print(hr); Serial.print(":"); Serial.print(min); Serial.print(":"); Serial.print(sec); Serial.print(" DOW"); Serial.println(dow);',
    ' Wire.beginTransmission(0x68); Wire.write(0x11); Wire.endTransmission(false); Wire.requestFrom(0x68,(uint8_t)2);',
    ' Serial.print("DS_T1:"); Serial.println(Wire.read()); Serial.print("DS_T2:"); Serial.println(Wire.read());',
    ' Serial.println("DS3231_DONE"); }',
    'void loop(){delay(1000);}',
  ].join('\n');

  test('openhw-esp32c61 I2C DS3231 exact readback (Wire/I2C0, pins 23/22) (compile-gated)', async ({ page }) => {
    test.skip(!on('i2c'), 'C61_ONLY filter');
    const r = await bridgeProbe(page, { rom: false });
    test.skip(!r.hasI2c || !r.bridge || r.i2cRc68 !== 0, seamSkipReason(r));
    const cp = await compileProbe(page, 'i2c', I2C_CODE);
    test.skip(cp.stage !== 'done', compileSkipReason('i2c', cp));
    const verdict = await runOnce(page, {
      components: [
        { id: 'board1', type: 'openhw-esp32c61', attrs: {}, x: 100, y: 100 },
        { id: 'sen1', type: 'openhw-ds3231', attrs: { address: '0x68', temperature: '23.5' }, x: 430, y: 120 },
      ],
      wires: [
        { from: 'board1:GPIO23', to: 'sen1:SDA' }, { from: 'board1:GPIO22', to: 'sen1:SCL' },
        { from: 'board1:3V3', to: 'sen1:VCC' }, { from: 'board1:GND.1', to: 'sen1:GND' },
      ],
      code: I2C_CODE,
    }, { forMs: 120000, selectTelemetry: ['sen1'], serialNeedle: 'DS3231_DONE' }, 'C61CHIP_I2C');
    const serial = String(verdict.serial || '');
    expect(serial).toContain('C61_I2C:0');
    const m = /DS3231_SET:(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) DOW(\d+)/.exec(serial);
    expect(m, serial.slice(-400)).toBeTruthy();
    expect([Number(m[1]), Number(m[2]), Number(m[3])]).toEqual([2025, 6, 15]);
    expect(Number(m[4])).toBe(12);
    expect(Number(m[5])).toBe(34);
    expect(Number(m[6])).toBeGreaterThanOrEqual(50);
    expect(Number(m[6])).toBeLessThanOrEqual(59);
    expect(Number(m[7])).toBe(7);
    expect(Number(/DS_T1:(\d+)/.exec(serial)?.[1])).toBe(23);
    expect(Number(/DS_T2:(\d+)/.exec(serial)?.[1])).toBe(128);
    await fqbnGuard(page, 'C61CHIP_I2C');
    await stopPage(page);
  });
});
