import { test, expect } from '@playwright/test';

// LEDC (PWM) host-truth cells for the two esp32sim chips with no LEDC
// browser cell yet (matrix P4/H2): guest Arduino LEDC at a known
// 1000 Hz / duty 128 (8-bit) drives a wired buzzer model; the runner's
// bridge_pwm snapshot (esp32sc-runner.ts driveEsp32Pwm:3969ff reads
// esp32sim_bridge_pwm_hz/duty per wired pin and calls onPWM/
// onPWMSignal) must make the buzzer report Buzzing at 1000 Hz — never
// from guest serial alone.
//
// Mirrored pattern (esp32sim-chips.spec.js on this pin):
//   S3/C3/C6 buzzer cell (:387ff): ledcAttach(16,1000,8) +
//     ledcWrite(16,128), wires GPIO16->bz1:SIG + GND.1->bz1:GND,
//     assert bz.status == 'Buzzing' and bz.frequency contains '1000'.
//   C5 LEDC cell (:842ff, reproof2): same shape on GPIO4 — "the pin
//     the engine esp32c5 pwm_output contract test proves" — with the
//     guest attach self-report (C5_LEDC_ATTACH:1) asserted alongside
//     the host buzzer truth. This spec copies that cell's shape,
//     per-chip pin/board/run-window from the chips spec's own
//     P4 (:923ff) and H2 (:1430ff) sections and the probe shape from
//     esp32sim-temp-chips.spec.js / esp32sim-rmt-chips.spec.js.
//   Guest-side duty/hz prints (loop ledcRead/ledcReadFreq) mirror
//     esp32-pwm.spec.js's ESPPWM_G: readback; they are auxiliary
//     guest evidence logged verbatim, not the host assert.
//
// Engine facts at the pin source (esp32sim f790cf42, the engine
// commit behind bridge pin e59a5a2f...; wasm/src/host_bridge.rs
// :1795/:1807 esp32sim_bridge_pwm_hz/duty over bus().pwm_output(pin)):
//   H2: native bridge snapshot test h2_bridge_pwm_snapshot_reports_
//     guest_ledc (host_bridge.rs:3137ff): guest-programmed LEDC
//     channel on GPIO4 (matrix signal 0, LEDC base 0x60008000,
//     clk_div 32000 from the 32 MHz XTAL) reads pwm_hz(4) == 1000.0
//     and pwm_duty(4) == 32768 (128/255 of 65535). Pin 4 is also
//     A3 in arduino-esp32 3.3.10 variants/esp32h2/pins_arduino.h and
//     the FE-proven wired pin in rmt-chips (h2-tx ring=4).
//   P4: LedcLayout::P4 model (esp32p4/src/periph.rs:1497 Ledc::new(
//     LedcLayout::P4); esp-periph/src/ledc.rs:78 matrix base 126 =
//     LEDC ch0 signal, :1319ff clock from HP_SYS_CLKRST
//     PERI_CLK_CTRL22 ledc_clock with XTAL sel 0 = 40 MHz) with the
//     native register-level proof ledc_rc_fast_is_seventeen_and_a_
//     half_megahertz (periph.rs:2147ff, output(pin) at signal 126).
//     The model is matrix-driven (any GPIO routed to LEDC ch0), so
//     the pin here is the FE/variant-proven GPIO20 = A4 in variants/
//     esp32p4/pins_arduino.h (wired live in esp32sim-i2s-chips p4-tx
//     BCK=20 and esp32sim-rmt-chips p4-tx ring=20 on this pin-family),
//     not the EV-board ETH_RMII_CRS_DV GPIO28 the register test uses.
//     Arduino-core ledcAttach auto-assigns the first free channel
//     (esp32-hal-ledc.c ledcAttach:292ff) regardless of pin, so the
//     guest channel lands on signal 126 either way.
//   Both chips: board type/attrs and run windows copy the chips
//     spec Arduino cells verbatim — P4 { type:'openhw-esp32p4',
//     attrs:{} } plain-factory (FQBN esp32p4:FlashSize=2M,
//     PartitionScheme=minimal via BOARD_FQBN.esp32p4, flashMb 2,
//     120 s window, delay(200) after Serial.begin before the first
//     print) and H2 { type:'openhw-esp32h2', attrs:{} } (FQBN
//     esp32:esp32:esp32h2, flashMb 4, 96 MHz, 120 s, delay(200)).
//
// Feature detection FIRST (in-page, temp-chips shape): instantiate
// the served pinned wasm, assert its sha256 == PINNED_WASM_SHA256
// (the const in esp32sim-chips.spec.js:18, truth here), construct
// this chip's bridge machine, and require the pwm snapshot exports
// present with an idle snapshot of hz=-1 / duty=-1 as seen from JS
// (the wasm returns u32::MAX, which JS Number() reads as i32 -1;
// no guest
// channel programmed yet). A missing export or a null bridge skips
// that chip with the verbatim probe as the reason — never a fake
// pass. A constructed bridge whose guest LEDC never snapshots does
// NOT skip: the buzzer assert fails honestly (the pre-fix C5 shape).
//
// Browser run 2026-12-15 (pin e59a5a2f..., preview :5543, serial,
// software-GL env, build 40.44s, launch gates availMiB 8407/8331
// two readings then 4566 pre-launch, load1 10.65-11.45, PSI full
// avg10 ~0.00-0.03, parallel lanes informational only):
//   PASS p4 (2.2m): probe shaOk, bridge 2367976 @360000000 Hz,
//     pwm exports present, idle hz/duty -1/-1; guest
//     P4_LEDC_ATTACH:1 + P4_LEDC_DUTY:128 HZ:1000 (98 samples,
//     first 0/0 transient); host bz {"status":"Buzzing",
//     "frequency":"1000 Hz"}, bzState pwmFrequencyHz 1000,
//     pwmDutyCycle 0.5000076295109483 (32768/65535), pulseUs 500.0076.
//   PASS h2 (2.3m): probe shaOk, bridge 1853008 @96000000 Hz,
//     idle -1/-1; guest H2_LEDC_ATTACH:1 + H2_LEDC_DUTY:128 HZ:1000
//     (248 samples); host bz Buzzing 1000 Hz, same duty/pulse state.
//   2 passed (4.5m), 0 skipped/failed.
//
// Filter: LEDC_ONLY=p4|h2 (comma list allowed, e.g. p4,h2).

const PINNED_WASM_SHA256 = 'e59a5a2f8bc82cd43b08f7aa2ff1ce99cbb1282677d44b76bb0a387c30ca5927';

const CELLS = [
  { key: 'p4', type: 'openhw-esp32p4', board: 'esp32p4', flashMb: 2, cpuHz: 360000000, pin: 20, runMs: 120000 },
  { key: 'h2', type: 'openhw-esp32h2', board: 'esp32h2', flashMb: 4, cpuHz: 96000000, pin: 4, runMs: 120000 },
];
const ONLY = (process.env.LEDC_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const CASES = ONLY.length ? CELLS.filter((c) => ONLY.includes(c.key)) : CELLS;

// Guest sketch: the C5 buzzer cell's shape (attach self-report +
// BZ=DONE analogue) with the chips-spec P4/H2 delay(200) after
// Serial.begin, plus esp32-pwm.spec-style loop readbacks. Duty
// 128/255 at 8-bit resolution; loop prints guest ledcRead/
// ledcReadFreq once a second so settled samples exist in serial.
const codeFor = (cell) => {
  const k = cell.key.toUpperCase();
  return [
    'void setup(){Serial.begin(115200);delay(200);',
    `Serial.print("${k}_LEDC_ATTACH:");Serial.println(ledcAttach(${cell.pin},1000,8)?1:0);`,
    `ledcWrite(${cell.pin},128);Serial.println("${k}_PWM_DONE");}`,
    `void loop(){Serial.print("${k}_LEDC_DUTY:");Serial.print(ledcRead(${cell.pin}));Serial.print(" HZ:");Serial.println(ledcReadFreq(${cell.pin}));delay(1000);}`,
  ].join('\n');
};

for (const cell of CASES) {
  test.describe(`esp32sim LEDC PWM buzzer (${cell.key})`, () => {
    test.setTimeout(300000);
    const K = cell.key.toUpperCase();

    test.beforeEach(async ({ page }) => {
      page.on('pageerror', (e) => console.log('LEDCCHIP_PAGEERROR:', String(e.message || e).slice(0, 300)));
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
      await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      await page.waitForTimeout(2000);
    });

    test(`${cell.type} LEDC ${cell.pin} 1kHz/128 buzzer -> host Buzzing 1000 Hz (pinned wasm)`, async ({ page }) => {
      // Per-chip feature detection on the served pinned wasm:
      // sha256, bridge construction for this board arg, pwm snapshot
      // exports present, idle pwm snapshot empty (hz -1 / duty MAX).
      const probe = await page.evaluate(async ({ board, flashMb, pin }) => {
        const bytes = new Uint8Array(await (await fetch('/wasm/esp32sim-bridge.wasm')).arrayBuffer());
        const d = await crypto.subtle.digest('SHA-256', bytes);
        const digest = Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
        const { instance } = await WebAssembly.instantiate(bytes, {
          env: { host_jit_compile: () => 0, host_jit_release: () => {}, host_log: () => {} },
        });
        const w = instance.exports;
        const out = {
          digest,
          hasPwmHz: typeof w.esp32sim_bridge_pwm_hz === 'function',
          hasPwmDuty: typeof w.esp32sim_bridge_pwm_duty === 'function',
          bridge: null, cpuHz: 0, hzIdle: null, dutyIdle: null,
        };
        if (!out.hasPwmHz || !out.hasPwmDuty || typeof w.esp32sim_new_bridge !== 'function') return out;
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
          out.hzIdle = Number(w.esp32sim_bridge_pwm_hz(emu, pin));
          out.dutyIdle = Number(w.esp32sim_bridge_pwm_duty(emu, pin));
          if (typeof w.esp32sim_delete === 'function') { try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ } }
        }
        return out;
      }, { board: cell.board, flashMb: cell.flashMb, pin: cell.pin });
      console.log(`LEDCCHIP-${cell.key} seam probe:`, JSON.stringify(probe));
      expect(probe.digest).toBe(PINNED_WASM_SHA256);
      test.skip(!probe.hasPwmHz || !probe.hasPwmDuty || !probe.bridge,
        `pinned wasm pwm seam missing for ${cell.board}: hasPwmHz=${probe.hasPwmHz} hasPwmDuty=${probe.hasPwmDuty} bridge=${probe.bridge} cpuHz=${probe.cpuHz} hzIdle=${probe.hzIdle} dutyIdle=${probe.dutyIdle} — guest cell not run (no fake pass)`);
      expect(probe.cpuHz).toBe(cell.cpuHz);
      expect(probe.hzIdle).toBe(-1);
      // JS Number() of the i32 return: u32::MAX duty reads back as -1.
      expect(probe.dutyIdle).toBe(-1);

      const setup = await page.evaluate(({ code, type, pin }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board1', type, attrs: {}, x: 100, y: 100 },
          { id: 'bz1', type: 'openhw-buzzer', attrs: {}, x: 430, y: 120 },
        ],
        wires: [
          { from: `board1:GPIO${pin}`, to: 'bz1:SIG' },
          { from: 'board1:GND.1', to: 'bz1:GND' },
        ],
        code,
      }), { code: codeFor(cell), type: cell.type, pin: cell.pin });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate((runMs) => window.OpenHWE2E.run({
        forMs: runMs, selectTelemetry: ['bz1'], serialNeedle: 'PWM_DONE', telemetryMode: 'detail',
      }), cell.runMs);
      expect(verdict.ok).toBe(true);
      const snapTail = await page.evaluate(() => {
        try { return String(window.OpenHWE2E.snapshot()?.serialText || ''); } catch { return ''; }
      }).catch(() => '');
      const serial = `${verdict.serial || ''}\n${snapTail}`;
      const bzT = (verdict.telemetry || []).find((x) => String(x.id) === 'bz1');
      const bz = bzT?.details?.custom || bzT?.details?.metrics?.custom || {};
      const bzState = bzT?.details?.state || {};
      // Guest-side readbacks (auxiliary evidence, esp32-pwm.spec
      // ESPPWM_G shape): settled samples near duty 128 / 1000 Hz.
      const guestDuty = [...serial.matchAll(/LEDC_DUTY:(\d+) HZ:(\d+)/g)].map((m) => ({ duty: Number(m[1]), hz: Number(m[2]) }));
      console.log(`LEDCCHIP-${cell.key}`, JSON.stringify({
        pass: verdict.pass, reasons: verdict.reasons, bz, bzState,
        attachLine: `${K}_LEDC_ATTACH:1`, hasAttach: serial.includes(`${K}_LEDC_ATTACH:1`),
        hasDone: serial.includes(`${K}_PWM_DONE`),
        guestDutyFirst: guestDuty.slice(0, 4), guestDutyCount: guestDuty.length,
        snapTail: snapTail.slice(-400),
      }));
      console.log(`LEDCCHIP-${cell.key} guest duty/hz samples:`, JSON.stringify(guestDuty.slice(0, 8)));
      expect(serial).toContain(`${K}_LEDC_ATTACH:1`);
      expect(serial).toContain(`${K}_PWM_DONE`);
      expect(guestDuty.some((s) => s.duty >= 100 && s.duty <= 160 && s.hz >= 900 && s.hz <= 1100)).toBe(true);
      // Host truth: the wired buzzer model, fed by the runner's
      // bridge_pwm snapshot — Buzzing at exactly 1000 Hz (the S3/C3/C6
      // and C5 buzzer-cell asserts, unchanged).
      expect(String(bz.status || '')).toBe('Buzzing');
      expect(String(bz.frequency || '')).toContain('1000');
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(700);
    });
  });
}
