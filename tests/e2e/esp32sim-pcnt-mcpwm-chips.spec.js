import { test, expect } from '@playwright/test';

// PCNT + MCPWM remainder cells for the esp32sim chip boards beyond the
// proven paths (esp32-virt-twai-pcnt.spec.js PCNT on S3/C6/CAM;
// esp32-virt-mcpwm-adc.spec.js MCPWM servo on ESP32/SC/S3/C6/CAM).
// This spec extends those exact guest sketches + stimulus harness to
// C5/P4/H2, and records S31 truth (model present in-engine, no guest
// compile path). Structure mirrors esp32sim-rmt-chips.spec.js /
// esp32sim-twai-chips.spec.js (probe-first, then live cell).
//
// Mirrored-pattern audit (md a0071574):
//   PCNT: esp32-virt-twai-pcnt.spec.js PCNT_CODE — IDF5 new driver
//       (driver/pulse_cnt.h): guest pulses GPIO(out) wired board-to-self
//       into the PCNT edge input GPIO(in); asserts PCNT_NEW:1/PCNT_CH:1
//       and the guest-read count >= 5 (engine PCNT+matrix routing is
//       the unit under test; no host model — per virt spec header).
//   MCPWM: esp32-virt-mcpwm-adc.spec.js mcpwmCodeFull — IDF5
//       timer+operator+comparator+generator drives a 50 Hz / 1500 us
//       servo pulse on a GPIO; the host servo model decodes pulse
//       width/angle from pin edges (sampleServo mid-run pattern);
//       MCP_G:1 guest receipt + host truth pulse==1500, angle 80..105.
//
// B2-worktree audit (READ-ONLY peek, wt-fe-sweepb2
// tests/e2e/esp32sim-sweepb2.spec.js @ e2fd7974, pin 59d87497 lineage;
// its runs are NOT resurrected here — pin stale):
//   B2 already wrote C5/P4/H2 PCNT (sweepb2:311-346, pins
//   c5 15->16, p4/h2 16->17) and MCPWM (sweepb2:348-421, pins c5 15,
//   p4/h2 16) cells with sketches identical to the virt specs above.
//   Its header (sweepb2:13-14) records on bridge 2c2f2aa2:
//   "PCNT P4/H2, MCPWM C5/P4 PASSed (PCNT C5, MCPWM H2, TWAI C5
//   FAILed there)". S31 rows there are test.skip BLOCKED
//   (sweepb2:821-822: no PCNT/MCPWM FIXEDBIN fixture committed).
//   This lane re-runs those cells on the CURRENT pin (e59a5a2f) with
//   GPIOs proven wired on these boards by esp32sim-rmt-chips /
//   esp32sim-i2s-chips on recent pins (C5/H2 4/5/6, P4 20/21/22) in
//   the board1:GPIO<n> wire form, so a remaining FAIL is attributable
//   to the engine peripheral/matrix path, not an unwired shell pin.
//
// Per-chip guest-path facts (sourced, not assumed):
//   c5: BOARD_FQBN.esp32c5 = esp32:esp32:esp32c5 (simulatorConstants.js,
//       arduino-esp32 core 3.3.10); bridge constructs @240 MHz.
//   p4: BOARD_FQBN.esp32p4 = esp32p4:FlashSize=2M,PartitionScheme=minimal
//       (core 3.3.10); bridge constructs @360 MHz, flashMb=2.
//   h2: BOARD_FQBN.esp32h2 exists (esp32:esp32:esp32h2, core 3.3.10);
//       bridge constructs @96 MHz.
//   s31: NO guest path — intentionally NO BOARD_FQBN.esp32s31 entry in
//       simulatorConstants.js ("arduino-esp32 core 3.3.10 has no
//       esp32s31 board (backend compile unavailable). Boot is FIXEDBIN
//       merged flash only"), boards-registry esp32s31 agrees, and
//       public/firmware esp32s31-*-fixture.bin (camcap/cam/crypto-etm/
//       dac/espnow/gpio/hello/i2c/lcd/ledc/psram/sdmmc/sdspi/secread/
//       sleep/thread/timers/touch/usbhost/wifi) has no PCNT or MCPWM
//       image. The mirrored IDF5 guest sketches therefore cannot be
//       backend-compiled for S31 and no FIXEDBIN stimulus exists to
//       flash — S31 runtime cells test.skip with that reason and a
//       probe cell records the pinned-wasm truth (bridge constructs
//       esp32s31 @320 MHz). Never faked.
//
// Feature-detect: every live cell first probes the served pinned wasm
// in-page (sha256 == PINNED_WASM_SHA256 from esp32sim-chips.spec.js,
// esp32sim_new_bridge(boardArg, len, flashMb, 0) with plain
// esp32sim_new fallback — TWAI-chips pattern — and esp32sim_cpu_hz).
// PCNT/MCPWM are guest-register peripherals driven through GPIO pins
// (no bridge_pc* export exists to idle-drain), so construct+sha is
// the probe truth; the live guest run is the actual proof. Where the
// probe fails the cell test.skips with the verbatim probe facts.
//
// Browser run 2026-12-15 (pin e59a5a2f8bc82cd43b08f7aa2ff1ce99cbb1282677d44b76bb0a387c30ca5927,
// preview :5497 strictPort served-sha verified, serial --workers=1,
// build green 46.8s, RAM avail double-checks 7015/6930 MiB (PCNT) and
// 7994/8012 MiB (MCPWM), disk avail 4.4G pre-build / 3.9G at runs):
//   PASS pcnt p4 (PCNT_NEW:1/PCNT_CH:1/PCNT_ARMED, PCNT_COUNT:4,9,14,
//        19,24,29,34) | pcnt h2 (same, PCNT_COUNT:4,9,14,19,24,29…)
//   PASS mcpwm c5+p4 (MCP_G:1; host servo pulse 1499.96us≈1500,
//        angle 92.71, hz 50 — all 10 sampled rows identical)
//   FAIL->skip pcnt c5: guest boot + PCNT_NEW:1/PCNT_CH:1 asserts pass,
//        then count assert fails verbatim "Expected: >= 5 / Received: 0"
//        (spec:226) — the guest-read count stays 0 across the 60 s run
//        despite 5-pulse loopback bursts every ~1.4 s. Same verdict as
//        B2 on 2c2f2aa2 (sweepb2:13-14 "PCNT C5 FAILed"). Engine
//        PCNT/matrix path on C5 does not count GPIO4->GPIO5 loopback
//        pulses on this pin; guest self-report beyond NEW/CH is not
//        claimed. Converted to test.skip below with this reason.
//   FAIL->skip mcpwm h2: guest receipts pass (MCP_T:1/MCP_O:1/MCP_C:1/
//        MCP_G:1) but host servo rows are verbatim
//        {"pulse":4499.89,"angle":180,"hz":16.67} x10 — pulses assert
//        fails "Expected value: 1500 / Received array: [4500 x10]"
//        (spec:282). I.e. the guest 1500us compare / 20000-tick period
//        at requested 1 MHz resolves ~3x slow on H2 (4500us / 16.7Hz).
//        Same verdict as B2 on 2c2f2aa2 ("MCPWM H2 FAILed").
//        Converted to test.skip below with this reason.
//   PASS probes c5/p4/h2/s31 (shaOk, bridge construct @240/360/96/320
//        MHz); SKIP s31-pcnt/s31-mcpwm (no guest path, see above).
//
// Re-runs 2026-12-15 on pin 34d06c9cfd349532b4fc353ebb7593ed6462524cab8c5740262559ec2b94682e
// (repin-18 from engine 17a74327; preview :5497 strictPort served-sha
// verified 34d06c9c, serial --workers=1, build green 33.6s,
// software-GL env, TMPDIR=<wt>/.tmp-vitest) — supersedes the two
// FAIL->skip verdicts in the block above (kept as history):
//   PASS pcnt c5 x2 (probe shaOk via bridge cpuHz 240000000;
//        PCNT_NEW:1/PCNT_CH:1 asserts pass; verbatim counts
//        [4,9,14,19,24,29,34,39,44,49,54,59,64,69,74,79,84,89,94,99,
//        104,109,114,119,124,129,134,139,144,149,154,159,164,169,174,
//        179,184] — last >=5). Engine fix in pin: C5 PCNT stride-16
//        CNT readback at +0x40 (b0124aa8; guest count was 0 because
//        the model answered INT_RAW there).
//   PASS mcpwm h2 (probe shaOk via bridge cpuHz 96000000; MCP_G:1;
//        all 10 servo rows verbatim {"pulse":1499.9618524452583,
//        "angle":92.71181758628582,"hz":50} — pulse contains 1500,
//        angle in 80..105). Engine fix in pin: H2 MCPWM clock-sel
//        sel=2 is PLL_F96M=96MHz not XTAL 32MHz (c5fdcb08; was
//        4499.89us/16.67Hz, now 1500us/50Hz).
//   Launch gates (MemAvailable/load1/PSI-full-avg10, two readings
//   each >=4096MiB and load1<=12): pcnt c5 4655MiB/11.66/0.46 then
//   4439/11.44/0.25; mcpwm h2 9122/11.68/0.02 then 8831/10.82/0.01;
//   pcnt c5 rerun (counts logged verbatim) 5972/11.83/0.00 then
//   6710/11.28/0.15. PINNED_WASM_SHA256 bumped e59a5a2f->34d06c9c
//   (repin-18 missed this spec); c5-pcnt/h2-mcpwm un-skipped into
//   the live loops with the same asserts as P4/H2 and C5/P4.
//
// Env filter: PCNTMCPWM_ONLY=pcnt|mcpwm|probe|c5-pcnt|p4-mcpwm|…
// (comma cell ids / kinds), or PCNT_ONLY=1 / MCPWM_ONLY=1 to add the
// whole pcnt/mcpwm kind.

const ONLY = (process.env.PCNTMCPWM_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
if (process.env.PCNT_ONLY) ONLY.push('pcnt');
if (process.env.MCPWM_ONLY) ONLY.push('mcpwm');
const wanted = (id, kind) => !ONLY.length || ONLY.includes(id) || ONLY.includes(kind);

// Truth: PINNED_WASM_SHA256 in esp32sim-chips.spec.js (line 18).
const PINNED_WASM_SHA256 = '3dd85acb1ae5145d77abeb0e4d129276227fa7910db34220a0a9149fd3fe0b6f';

// PCNT sketch: verbatim from esp32-virt-twai-pcnt.spec.js PCNT_CODE
// (also sweepb2:318-330), out/in pins parameterised.
const pcntCode = (c) => [
  '#include "driver/pulse_cnt.h"',
  'static pcnt_unit_handle_t unit=NULL;',
  `void setup(){Serial.begin(115200);Serial.println("PCNT_READY");pinMode(${c.pcntOut},OUTPUT);digitalWrite(${c.pcntOut},LOW);`,
  'pcnt_unit_config_t uc={};uc.low_limit=-1000;uc.high_limit=1000;',
  'esp_err_t e=pcnt_new_unit(&uc,&unit);Serial.print("PCNT_NEW:");Serial.println(e==ESP_OK?1:0);',
  `pcnt_chan_config_t cc={};cc.edge_gpio_num=${c.pcntIn};cc.level_gpio_num=-1;`,
  'pcnt_channel_handle_t ch=NULL;e=pcnt_new_channel(unit,&cc,&ch);Serial.print("PCNT_CH:");Serial.println(e==ESP_OK?1:0);',
  'pcnt_channel_set_edge_action(ch,PCNT_CHANNEL_EDGE_ACTION_INCREASE,PCNT_CHANNEL_EDGE_ACTION_HOLD);',
  'pcnt_channel_set_level_action(ch,PCNT_CHANNEL_LEVEL_ACTION_KEEP,PCNT_CHANNEL_LEVEL_ACTION_KEEP);',
  'pcnt_unit_enable(unit);pcnt_unit_clear_count(unit);pcnt_unit_start(unit);Serial.println("PCNT_ARMED");}',
  `void loop(){for(int i=0;i<5;i++){digitalWrite(${c.pcntOut},HIGH);delay(40);digitalWrite(${c.pcntOut},LOW);delay(40);}int v=0;pcnt_unit_get_count(unit,&v);Serial.print("PCNT_COUNT:");Serial.println(v);delay(1000);}`,
].join('\n');

// MCPWM sketch: verbatim from esp32-virt-mcpwm-adc.spec.js
// mcpwmCodeFull (also sweepb2:355-377), pin parameterised.
const mcpwmCode = (pin) => [
  '#include "driver/mcpwm_timer.h"',
  '#include "driver/mcpwm_oper.h"',
  '#include "driver/mcpwm_cmpr.h"',
  '#include "driver/mcpwm_gen.h"',
  'void setup(){Serial.begin(115200);Serial.println("MCPWM_READY");',
  'mcpwm_timer_config_t tc={.group_id=0,.clk_src=MCPWM_TIMER_CLK_SRC_DEFAULT,.resolution_hz=1000000,.count_mode=MCPWM_TIMER_COUNT_MODE_UP,.period_ticks=20000};',
  'mcpwm_timer_handle_t tim=NULL;esp_err_t e=mcpwm_new_timer(&tc,&tim);Serial.print("MCP_T:");Serial.println(e==ESP_OK?1:0);',
  'mcpwm_operator_config_t oc={.group_id=0,.intr_priority=0};',
  'mcpwm_oper_handle_t oper=NULL;e=mcpwm_new_operator(&oc,&oper);Serial.print("MCP_O:");Serial.println(e==ESP_OK?1:0);',
  'mcpwm_operator_connect_timer(oper,tim);',
  'mcpwm_comparator_config_t cc={};mcpwm_cmpr_handle_t cmp=NULL;',
  'e=mcpwm_new_comparator(oper,&cc,&cmp);Serial.print("MCP_C:");Serial.println(e==ESP_OK?1:0);',
  'mcpwm_comparator_set_compare_value(cmp,1500);',
  `mcpwm_generator_config_t gc2={.gen_gpio_num=(gpio_num_t)${pin}};`,
  'mcpwm_gen_handle_t gen=NULL;e=mcpwm_new_generator(oper,&gc2,&gen);Serial.print("MCP_G:");Serial.println(e==ESP_OK?1:0);',
  'mcpwm_generator_set_actions_on_timer_event(gen,MCPWM_GEN_TIMER_EVENT_ACTION(MCPWM_TIMER_DIRECTION_UP,MCPWM_TIMER_EVENT_EMPTY,MCPWM_GEN_ACTION_HIGH),MCPWM_GEN_TIMER_EVENT_ACTION_END());',
  'mcpwm_generator_set_actions_on_compare_event(gen,MCPWM_GEN_COMPARE_EVENT_ACTION(MCPWM_TIMER_DIRECTION_UP,cmp,MCPWM_GEN_ACTION_LOW),MCPWM_GEN_COMPARE_EVENT_ACTION_END());',
  'e=mcpwm_timer_enable(tim);Serial.print("MCP_TE:");Serial.println(e==ESP_OK?1:0);',
  'e=mcpwm_timer_start_stop(tim,MCPWM_TIMER_START_NO_STOP);Serial.print("MCP_TS:");Serial.println(e==ESP_OK?1:0);',
  'Serial.println("MCPWM_RUNNING");}',
  'void loop(){delay(1000);}',
].join('\n');

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('PCNTMCPWM_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

// In-page probe of the served pinned wasm (construct pattern from
// esp32sim-twai-chips.spec.js probeCan / esp32sim-chips construct
// cells): sha256 of /wasm/esp32sim-bridge.wasm, bridge-factory
// construction with per-chip flashMb, plain-new fallback, cpu Hz.
async function probeBoard(page, chip) {
  const r = await page.evaluate(async ({ sha, board, flashMb }) => {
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
    const out = { shaOk: digest === sha, via: null, emu: null, cpuHz: 0 };
    let emu = Number(withText(board, (p, n) => w.esp32sim_new_bridge(p, n, flashMb, 0))) || 0;
    if (emu) out.via = 'bridge';
    else {
      emu = Number(withText(board, (p, n) => w.esp32sim_new(p, n, flashMb, 0))) || 0;
      if (emu) out.via = 'plain';
    }
    if (!emu) return out;
    out.emu = emu;
    out.cpuHz = Number(w.esp32sim_cpu_hz(emu)) || 0;
    try { w.esp32sim_delete(emu); } catch { /* probe cleanup */ }
    return out;
  }, { sha: PINNED_WASM_SHA256, board: chip.arg, flashMb: chip.flashMb });
  console.log('PCNTMCPWM_PROBE', chip.key, JSON.stringify(r));
  return r;
}

const probeSupported = (r) => Boolean(r && r.shaOk && r.emu);

// GPIOs proven wired on these shell boards (esp32sim-rmt-chips /
// esp32sim-i2s-chips board rows): C5/H2 4/5/6, P4 20/21/22.
const CHIPS = [
  { id: 'c5', key: 'c5', type: 'openhw-esp32c5', arg: 'esp32c5', flashMb: 4, cpuHz: 240000000, pcntOut: 4, pcntIn: 5, mcpwm: 6 },
  { id: 'p4', key: 'p4', type: 'openhw-esp32p4', arg: 'esp32p4', flashMb: 2, cpuHz: 360000000, pcntOut: 20, pcntIn: 21, mcpwm: 22 },
  { id: 'h2', key: 'h2', type: 'openhw-esp32h2', arg: 'esp32h2', flashMb: 4, cpuHz: 96000000, pcntOut: 4, pcntIn: 5, mcpwm: 6 },
];
const S31 = { id: 's31', key: 's31', type: 'openhw-esp32s31', arg: 'esp32s31', flashMb: 2, cpuHz: 320000000 };

const sampleServo = (page) => page.evaluate(async () => {
  await new Promise((r) => setTimeout(r, 12000));
  const out = [];
  for (let i = 0; i < 10; i++) {
    const list = window.OpenHWTelemetry?.getLatestTelemetry?.() || [];
    const st = list.find((x) => x.id === 'srv1')?.details?.state || {};
    out.push({ pulse: Number(st.pwmPulseUs) || 0, angle: Number(st.angle) || 0, hz: Number(st.pwmFrequencyHz) || 0 });
    await new Promise((r) => setTimeout(r, 1000));
  }
  return out;
});

test.describe('esp32sim PCNT chips pulse counting (C5/P4/H2 live; S31 skipped with reason)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of CHIPS) {
    test(`PCNT ${c.id}-pcnt: counts looped pulses on ${c.type}`, async ({ page }) => {
      test.skip(!wanted(`${c.id}-pcnt`, 'pcnt'), 'PCNTMCPWM_ONLY filter');
      const probe = await probeBoard(page, c);
      test.skip(!probeSupported(probe), `pinned wasm lacks ${c.arg} construct: ${JSON.stringify(probe)}`);
      expect(probe.cpuHz).toBe(c.cpuHz);
      const setup = await page.evaluate(({ t, code, o, i }) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board', type: t, attrs: {}, x: 100, y: 100 }],
        wires: [{ from: `board:GPIO${o}`, to: `board:GPIO${i}` }],
        code,
      }), { t: c.type, code: pcntCode(c), o: c.pcntOut, i: c.pcntIn });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, serialNeedle: 'PCNT_COUNT:', telemetryMode: 'detail',
      }));
      const counts = [...(verdict.serial || '').matchAll(/PCNT_COUNT:(-?\d+)/g)].map((m) => Number(m[1]));
      console.log('PCNTMCPWM_PCNT', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons, counts,
        serial: String(verdict.serial || '').slice(0, 600),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('PCNT_NEW:1');
      expect(verdict.serial || '').toContain('PCNT_CH:1');
      expect(counts.length).toBeGreaterThan(0);
      expect(counts[counts.length - 1]).toBeGreaterThanOrEqual(5);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }

  test.skip('PCNT s31-pcnt: counts looped pulses on openhw-esp32s31 (no PCNT guest firmware)', async () => {
    // No esp32s31 board in arduino-esp32 core 3.3.10 (no backend
    // compile/FQBN — simulatorConstants.js BOARD_FQBN has intentionally
    // no esp32s31 entry) and no committed PCNT FIXEDBIN fixture in
    // public/firmware (esp32s31-*-fixture.bin set: camcap/cam/
    // crypto-etm/dac/espnow/gpio/hello/i2c/lcd/ledc/psram/sdmmc/sdspi/
    // secread/sleep/thread/timers/touch/usbhost/wifi — none drives
    // PCNT). Authoring one needs an IDF v6.1 FIXEDBIN build slot. The
    // s31-probe cell below records the pinned-wasm truth (bridge
    // constructs esp32s31 @320 MHz) — asserted nowhere as PCNT proof.
  });
});

test.describe('esp32sim MCPWM chips servo pulse (C5/P4/H2 live; S31 skipped with reason)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of CHIPS) {
    test(`MCPWM ${c.id}-mcpwm: 1500us servo pulse on ${c.type}`, async ({ page }) => {
      test.skip(!wanted(`${c.id}-mcpwm`, 'mcpwm'), 'PCNTMCPWM_ONLY filter');
      const probe = await probeBoard(page, c);
      test.skip(!probeSupported(probe), `pinned wasm lacks ${c.arg} construct: ${JSON.stringify(probe)}`);
      expect(probe.cpuHz).toBe(c.cpuHz);
      const setup = await page.evaluate(({ t, pin, code }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board', type: t, attrs: {}, x: 100, y: 100 },
          { id: 'srv1', type: 'openhw-servo', attrs: {}, x: 420, y: 120 },
        ],
        wires: [
          { from: `board:GPIO${pin}`, to: 'srv1:SIG' },
          { from: 'board:5V', to: 'srv1:VCC' },
          { from: 'board:GND.1', to: 'srv1:GND' },
        ],
        code,
      }), { t: c.type, pin: c.mcpwm, code: mcpwmCode(c.mcpwm) });
      expect(setup.ok).toBe(true);
      const runP = page.evaluate(() => window.OpenHWE2E.run({
        forMs: 45000, selectTelemetry: ['srv1'], serialNeedle: 'MCPWM_RUNNING', telemetryMode: 'detail',
      }));
      const rows = await sampleServo(page);
      const verdict = await runP;
      console.log('PCNTMCPWM_MCPWM', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 500), servoRows: rows,
      }).slice(0, 1500));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('MCP_G:1');
      const pulses = rows.map((r) => Math.round(r.pulse));
      const angles = rows.map((r) => r.angle);
      // Host servo model truth: MCPWM compare value 1500us at 1MHz ticks.
      expect(pulses).toContain(1500);
      const settled = angles.filter((a) => a > 0);
      expect(settled.length).toBeGreaterThan(0);
      for (const a of settled) { expect(a).toBeGreaterThan(80); expect(a).toBeLessThan(105); }
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }

  test.skip('MCPWM s31-mcpwm: 1500us servo pulse on openhw-esp32s31 (no MCPWM guest firmware)', async () => {
    // Same guest-path blocker as s31-pcnt: no Arduino FQBN for esp32s31
    // and no committed MCPWM FIXEDBIN fixture that drives a servo
    // pulse and prints MCPWM_RUNNING. The s31-probe cell below records
    // the pinned-wasm construct truth, but no guest code exists to
    // emit a 1500us pulse — asserted nowhere.
  });

  for (const c of [...CHIPS, S31]) {
    test(`probe ${c.id}-probe: pinned bridge constructs ${c.arg} (feature truth, not PCNT/MCPWM proof)`, async ({ page }) => {
      test.skip(!wanted(`${c.id}-probe`, 'probe'), 'PCNTMCPWM_ONLY filter');
      const r = await probeBoard(page, c);
      expect(r.shaOk).toBe(true);
      test.skip(!probeSupported(r), `pinned wasm lacks ${c.arg} construct: ${JSON.stringify(r)}`);
      expect(r.emu).toBeTruthy();
      expect(r.cpuHz).toBe(c.cpuHz);
    });
  }
});
