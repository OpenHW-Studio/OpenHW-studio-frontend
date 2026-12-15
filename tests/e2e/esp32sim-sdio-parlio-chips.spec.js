import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';

// SDIO slave/host cells for ESP32-C6 / ESP32-C5 / ESP32-P4 + PARLIO TX
// cell for ESP32-C5 (audit-first lane pin e59a5a2f; LIVE on pin 3887ce52).
//
// AUDIT (2026-12-15, this file):
// - Existing SDIO cells: classic/SC/CAM SDIO *slave* end-to-end in
//   esp32-sdio-slave.spec.js (committed IDF FIXEDBIN flash +
//   openhw-sdio-host component over esp32sim_bridge_slc_host_push/take,
//   host-truth echo asserted); SDMMC *host* raw-register cells in
//   esp32sim-sdmmc-classic.spec.js (classic) and esp32sim-sdmmc-s3.spec.js
//   (S3). No C6/C5 SDIO cell existed; no P4 SDIO cell existed.
// - Existing PARLIO cell: esp32sim-parlio.spec.js — C6 live (same IDF
//   TX-driver sketch), C5 test.skip BLOCKED-engine on the OLD pin
//   2c2f2aa2 (guest hangs in parlio_tx_unit_transmit after EN:0).
//   That spec was touched 2026-12-15 (c461612e), so this lane keeps a
//   new file instead of editing it; the C5 PARLIO body below is the
//   verbatim sketch from that spec, un-skipped because pin e59a5a2f's
//   engine source (esp32sim f790cf42) carries the C5 PARLIO fix
//   (TX_DATA_CFG +0x10, wid-sel [31:29], PCR clock +0xb4, DMA-EOF
//   completion — esp32c5/src/parlio.rs header sourced to IDF v5.5.4
//   parl_io_reg.h; landed via the b5363b6c squash lineage, cf.
//   repin6-branch 0d67046c) and the C5 SLC bridge arms.
// - Engine SDIO slave at pin e59a5a2f: wasm/src/host_bridge.rs
//   esp32sim_bridge_slc_host_push/take dispatch classic ESP32, C6 and
//   C5 only (esp32c6_bus/esp32c5_bus helpers beside esp32_bus); every
//   other chip returns refused (1/0). C6/C5 mount the shared SDIO
//   slave core (esp32c6/src/sdio.rs, esp32c5/src/sdio.rs;
//   SOC_SDIO_SLAVE_SUPPORTED=1 in both IDF v5.5.4 soc_caps.h).
// - P4 SDIO: ABSENT as a slave. esp32p4/src has no sdio/SLC-slave
//   module (only the SDMMC host, SdmmcLayout::Esp32p4, plus the
//   has_sdio coproc link where a C6 dies talks SDIO to the P4 host),
//   the wasm SLC dispatch has no P4 arm, and IDF v5.5.4 esp32p4
//   soc_caps.h has no SOC_SDIO_SLAVE_SUPPORTED — the classic spec
//   probed the sdio_slave_initialize sketch FAILING TO LINK on the
//   P4 FQBN (undefined reference). So P4 gets a skip-with-reason
//   below, never a faked cell. SPLIT HONESTY: P4 *SDMMC host* (SD
//   card CMD0/8/41/2/3/7/24/17 over the engine SdCard) is already
//   browser-proven by the D3 cell in esp32sim-sweepd3.spec.js — that
//   proves the SD-card host half, NOT an SDIO-device (CMD5) host
//   session and NOT a slave. The matrix "SDIO slave/host" row for P4
//   therefore stays open on both halves from this file's evidence.
// - C6/C5 SDMMC-host is N/A silicon (matrix SDMMC row), so the C6/C5
//   cells here claim SDIO *slave* only: guest sketch below is the
//   Arduino adaptation of the classic FIXEDBIN echo firmware source
//   in public/firmware/esp32-sdio-slave-NOTICE.txt (IDF v5.5.4
//   sdio_slave packet mode), printing the identical serial tokens
//   SDIO_SLAVE_READY / SDIO_SLAVE_RX len=16 /
//   SDIO_SLAVE_ECHO_SENT len=16. The browser openhw-sdio-host
//   component owns the CMD5/CCCR host bookkeeping exactly as in the
//   classic cell (seam split documented there); the packet echo
//   asserted here is real guest SLC DMA through the two bridge queue
//   exports, never serial-only.
// - S31 PARLIO (audit only, per lane brief): engine mounts PARLIO TX
//   (esp32s31/src/parlio.rs) but there is no guest path — no esp32s31
//   Arduino FQBN and no PARLIO FIXEDBIN fixture; already skipped with
//   reason in esp32sim-parlio.spec.js. No new claim here.
//
// LIVE (2026-12-15, pin 3887ce52 = repin-15, bridge sha256
// 3887ce52735bbfdabfdd1f55c6dbfc4163e414d17baf9c8455812a1e05f6a877,
// preview :5547, serial --workers=1 per cell): ALL THREE PASS.
// Backend Arduino compile/link of the sdio_slave sketch SUCCEEDED on
// both chips (prep risk resolved): C6 "[CompileTiming] {cache: miss,
// fqbn: esp32:esp32:esp32c6, builder: arduino-cli}" and C5 same with
// fqbn esp32:esp32:esp32c5 (both SDIO and PARLIO sketches cache-miss
// compiled). C6 SDIO serial SDIO_SLAVE_INIT:0 / SDIO_SLAVE_READY /
// SDIO_SLAVE_RX len=16 / SDIO_SLAVE_ECHO_SENT len=16; host truth
// state=echo lastRxText=OPENHW-SDIO-PING lastRxLen=16 echoMatch=true
// r4Hex=0xa0ff8000. C5 SDIO identical tokens + host truth (plus
// benign MSPI PSRAM dummy-cacheline error line in boot serial).
// C5 PARLIO serial PARLIO_START / PARLIO_NEW:0 / PARLIO_EN:0 /
// PARLIO_TX:0 / PARLIO_WAIT:0 / PARLIO_DONE. P4 SDIO skip stands
// (N/A silicon, see below).
//
// Env: SDIOPARLIO_ONLY=c6-sdio|c5-sdio|c5-parlio runs one cell only.
const ONLY = process.env.SDIOPARLIO_ONLY || '';
const PACKET = 'OPENHW-SDIO-PING';

// Guest SDIO-slave echo sketch (backend-compiled, Arduino wrapper
// around the IDF sdio_slave driver; body adapted verbatim-in-tokens
// from public/firmware/esp32-sdio-slave-NOTICE.txt app_main.c).
const SDIO_SLAVE_CODE = [
  '#include <Arduino.h>',
  '#include "freertos/FreeRTOS.h"',
  '#include "freertos/task.h"',
  'extern "C" {',
  '#include "driver/sdio_slave.h"',
  '}',
  '#define SDIO_SLAVE_QUEUE_SIZE 11',
  '#define BUFFER_SIZE 128',
  '#define BUFFER_NUM 16',
  'static uint8_t buffer[BUFFER_NUM][BUFFER_SIZE] = {};',
  'static bool slave_ready = false;',
  'static void event_cb(uint8_t pos) {',
  '  if (pos == 0) sdio_slave_write_reg(0, 0);',
  '}',
  'void setup() {',
  '  Serial.begin(115200); delay(300);',
  '  sdio_slave_config_t config = {};',
  '  config.sending_mode = SDIO_SLAVE_SEND_PACKET;',
  '  config.send_queue_size = SDIO_SLAVE_QUEUE_SIZE;',
  '  config.recv_buffer_size = BUFFER_SIZE;',
  '  config.event_cb = event_cb;',
  '#ifdef CONFIG_SDIO_DAT2_DISABLED',
  '  config.flags |= SDIO_SLAVE_FLAG_DAT2_DISABLED;',
  '#endif',
  '  esp_err_t ret = sdio_slave_initialize(&config);',
  '  Serial.printf("SDIO_SLAVE_INIT:%d\\n", (int)ret);',
  '  if (ret != ESP_OK) { Serial.println("SDIO_SLAVE_FAIL"); return; }',
  '  sdio_slave_write_reg(0, 0);',
  '  for (int i = 0; i < BUFFER_NUM; i++) {',
  '    sdio_slave_buf_handle_t handle = sdio_slave_recv_register_buf(buffer[i]);',
  '    if (handle != NULL) sdio_slave_recv_load_buf(handle);',
  '  }',
  '  sdio_slave_set_host_intena(SDIO_SLAVE_HOSTINT_SEND_NEW_PACKET);',
  '  sdio_slave_start();',
  '  slave_ready = true;',
  '  Serial.println("SDIO_SLAVE_READY");',
  '}',
  'void loop() {',
  '  if (!slave_ready) { delay(1000); return; }',
  '  const TickType_t non_blocking = 0, blocking = portMAX_DELAY;',
  '  sdio_slave_buf_handle_t recv_queue[BUFFER_NUM];',
  '  int packet_size = 0;',
  '  sdio_slave_buf_handle_t handle;',
  '  esp_err_t ret = sdio_slave_recv_packet(&handle, non_blocking);',
  '  if (ret != ESP_ERR_TIMEOUT) {',
  '    recv_queue[packet_size++] = handle;',
  '    while (ret == ESP_ERR_NOT_FINISHED) {',
  '      ret = sdio_slave_recv_packet(&handle, blocking);',
  '      recv_queue[packet_size++] = handle;',
  '    }',
  '    int packet_len = 0;',
  '    for (int i = 0; i < packet_size; i++) {',
  '      size_t buf_len;',
  '      sdio_slave_recv_get_buf(recv_queue[i], &buf_len);',
  '      packet_len += (int)buf_len;',
  '    }',
  '    Serial.printf("SDIO_SLAVE_RX len=%d\\n", packet_len);',
  '    for (int i = 0; i < packet_size; i++) {',
  '      handle = recv_queue[i];',
  '      size_t length;',
  '      uint8_t *ptr = sdio_slave_recv_get_buf(handle, &length);',
  '      void *send_args = handle;',
  '      ret = sdio_slave_send_queue(ptr, length, send_args, non_blocking);',
  '      if (ret == ESP_ERR_TIMEOUT) sdio_slave_recv_load_buf(handle);',
  '    }',
  '    Serial.printf("SDIO_SLAVE_ECHO_SENT len=%d\\n", packet_len);',
  '  }',
  '  for (;;) {',
  '    void *send_args = NULL;',
  '    ret = sdio_slave_send_get_finished(&send_args, 0);',
  '    if (ret == ESP_ERR_TIMEOUT) break;',
  '    handle = (sdio_slave_buf_handle_t)send_args;',
  '    sdio_slave_recv_load_buf(handle);',
  '  }',
  '  delay(1);',
  '}',
].join('\n');

// C5 PARLIO TX sketch — verbatim from esp32sim-parlio.spec.js.
const PARLIO_CODE = [
  '#include <Arduino.h>',
  'extern "C" {',
  '#include "driver/parlio_tx.h"',
  '}',
  'static parlio_tx_unit_handle_t tx_unit = NULL;',
  'void setup() {',
  '  Serial.begin(115200); delay(300);',
  '  Serial.println("PARLIO_START");',
  '  parlio_tx_unit_config_t cfg = {};',
  '  cfg.clk_src = PARLIO_CLK_SRC_DEFAULT;',
  '  cfg.clk_in_gpio_num = (gpio_num_t)-1;',
  '  cfg.output_clk_freq_hz = 1000000;',
  '  cfg.data_width = 8;',
  '  for (int i = 0; i < 8; i++) cfg.data_gpio_nums[i] = (gpio_num_t)(4 + i);',
  '  cfg.clk_out_gpio_num = (gpio_num_t)12;',
  '  cfg.valid_gpio_num = (gpio_num_t)13;',
  '  cfg.valid_start_delay = 0; cfg.valid_stop_delay = 0;',
  '  cfg.trans_queue_depth = 4; cfg.max_transfer_size = 64; cfg.dma_burst_size = 16;',
  '  cfg.sample_edge = PARLIO_SAMPLE_EDGE_NEG;',
  '  cfg.bit_pack_order = PARLIO_BIT_PACK_ORDER_LSB;',
  '  memset(&cfg.flags, 0, sizeof(cfg.flags));',
  '  esp_err_t e1 = parlio_new_tx_unit(&cfg, &tx_unit);',
  '  Serial.printf("PARLIO_NEW:%d\\n", (int)e1);',
  '  if (e1 == ESP_OK) {',
  '    esp_err_t e2 = parlio_tx_unit_enable(tx_unit);',
  '    Serial.printf("PARLIO_EN:%d\\n", (int)e2);',
  '    uint8_t buf[4] = {0xA5, 0x3C, 0xFF, 0x00};',
  '    parlio_transmit_config_t tc = {}; memset(&tc, 0, sizeof(tc));',
  '    esp_err_t e3 = parlio_tx_unit_transmit(tx_unit, buf, 32, &tc);',
  '    Serial.printf("PARLIO_TX:%d\\n", (int)e3);',
  '    esp_err_t e4 = parlio_tx_unit_wait_all_done(tx_unit, 2000);',
  '    Serial.printf("PARLIO_WAIT:%d\\n", (int)e4);',
  '  }',
  '  Serial.println("PARLIO_DONE");',
  '}',
  'void loop() { delay(5000); }',
].join('\n');

// Runner/component SDIO state, wherever the harness surfaces it
// (mirrors esp32-sdio-slave.spec.js sdioStateOf).
function sdioStateOf(verdict, id) {
  const live = (verdict.liveOop || {})[id] || {};
  if (live.sdioState || live.lastRxText || live.r4Hex) return live;
  const st = live.state || {};
  if (st.lastRxText || st.sdio) return st.sdio || st;
  const tel = (verdict.telemetry || []).find((t) => t.id === id);
  const d = tel?.details || {};
  const cand = d.state || d.metrics?.state || d.custom || d.metrics?.custom || {};
  if (cand.lastRxText || cand.sdioState || cand.sdio) return cand.sdio || cand;
  const boardTel = (verdict.telemetry || []).find((t) => t.id === 'board1');
  const bs = boardTel?.details?.state || boardTel?.details?.metrics?.state || {};
  if (bs.sdio) return bs.sdio;
  if (live.sdio) return live.sdio;
  return null;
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

const SDIO_CHIPS = [
  { key: 'c6', type: 'openhw-esp32c6' },
  { key: 'c5', type: 'openhw-esp32c5' },
].filter((c) => !ONLY || ONLY === `${c.key}-sdio`);
const RUN_PARLIO_C5 = !ONLY || ONLY === 'c5-parlio';

test.describe('SDIO slave (C6/C5) + PARLIO TX (C5) — pin 3887ce52 cells', () => {
  test.setTimeout(300000);
  let workerLines = [];

  test.beforeEach(async ({ page }) => {
    workerLines = [];
    page.on('pageerror', (e) => console.log('SDIOPARLIO_PAGEERROR:', String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) {
        workerLines.push(t);
        console.log('SDIOPARLIO_WORKER:', t.slice(0, 600));
      }
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  });

  function sdioTruthLines() {
    return workerLines
      .filter((l) => l.includes('SDIO host truth'))
      .map((l) => { try { return JSON.parse(l.slice(l.indexOf('{'))); } catch { return null; } })
      .filter(Boolean);
  }

  for (const chip of SDIO_CHIPS) {
    // SDIO *slave* only — C6/C5 have no SDMMC/SDIO host silicon
    // (matrix SDMMC row N/A); see header split note.
    test(`${chip.type} SDIO slave CMD5 negotiation + CMD53 packet echo through slc_host_push/take`, async ({ page }) => {
      const setupCircuit = () => page.evaluate((args) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board1', type: args.type, attrs: {}, x: 100, y: 100 },
          // Pin-less virtual SDIO host; the runner attaches the SLC
          // queue transport to it by type (classic cell pattern).
          { id: 'sdio1', type: 'openhw-sdio-host', attrs: { packet: args.packet }, x: 450, y: 120 },
        ],
        wires: [],
        code: args.code,
      }), { type: chip.type, packet: PACKET, code: SDIO_SLAVE_CODE });
      const setup = await setupCircuit();
      expect(setup.ok).toBe(true);

      const runOnce = () => page.evaluate(() => window.OpenHWE2E.run({
        forMs: 120000, serialNeedle: 'SDIO_SLAVE_ECHO_SENT',
        selectTelemetry: ['board1', 'sdio1'], telemetryMode: 'detail',
      }));
      let verdict = await runOnce();
      if (!verdict.serialLines) {
        await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
        await page.waitForTimeout(3000);
        await setupCircuit();
        verdict = await runOnce();
      }
      const rssKb = chromiumVmRssKb();
      console.log('SDIOPARLIO_RSS_KB:', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
      console.log(`SDIO_VERDICT_${chip.key}:`, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-1000),
      }));
      console.log('SDIO_LIVEOOP_SDIO1:', JSON.stringify((verdict.liveOop || {}).sdio1 || {}).slice(0, 1200));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot()).catch(() => null);
      const allSerial = `${String(verdict.serial || '')}\n${String(snap?.serialText || '')}`;
      console.log('SDIO_SNAP_TAIL_HAS:', JSON.stringify({
        ready: String(snap?.serialText || '').includes('SDIO_SLAVE_READY'),
        echo: String(snap?.serialText || '').includes('SDIO_SLAVE_ECHO_SENT'),
      }));
      expect(allSerial).toContain('SDIO_SLAVE_INIT:0');
      expect(allSerial).toContain('SDIO_SLAVE_READY');
      expect(allSerial).toContain('SDIO_SLAVE_RX len=16');
      expect(allSerial).toContain('SDIO_SLAVE_ECHO_SENT len=16');

      // Host truth: echo packet back at the SDIO host byte-exact.
      const truths = sdioTruthLines();
      console.log(`SDIO_HOST_TRUTHS_${chip.key}:`, JSON.stringify(truths));
      const echo = truths.find((t) => t.state === 'echo' && t.lastRxText === PACKET);
      expect(echo).toBeTruthy();
      expect(echo.echoMatch).toBe(true);
      expect(echo.lastRxLen).toBe(16);
      expect(echo.r4Hex).toBe('0xa0ff8000');

      const st = sdioStateOf(verdict, 'sdio1');
      console.log(`SDIO_STATE_SDIO1_${chip.key}:`, JSON.stringify(st));
      expect(st).not.toBeNull();
      expect(st.lastRxText).toBe(PACKET);
      expect(Number(st.lastRxLen)).toBe(16);
      expect(st.echoMatch).toBe(true);
      expect(Number(st.packetsReceived)).toBeGreaterThanOrEqual(1);
      expect(Number(st.packetsSent)).toBeGreaterThanOrEqual(1);
      expect(st.r4Hex || st.r4 || '').toBeTruthy();

      expect(rssKb).toBeLessThanOrEqual(2097152);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  }

  if (RUN_PARLIO_C5) {
    // Verbatim body from esp32sim-parlio.spec.js C5 case, un-skipped:
    // pin e59a5a2f carries the C5 PARLIO TX register-map/clock/DMA-EOF
    // fix that the old-pin BLOCKED-engine skip cites (see header).
    test('openhw-esp32c5 PARLIO TX unit transmits 4 bytes (all driver calls ESP_OK)', async ({ page }) => {
      const setupCircuit = () => page.evaluate((args) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'board1', type: args.type, attrs: {}, x: 100, y: 100 }],
        wires: [], code: args.code,
      }), { type: 'openhw-esp32c5', code: PARLIO_CODE });
      const setup = await setupCircuit();
      expect(setup.ok).toBe(true);

      const runOnce = () => page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, serialNeedle: 'PARLIO_DONE', telemetryMode: 'detail',
      }));
      let verdict = await runOnce();
      if (!verdict.serialLines) {
        await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
        await page.waitForTimeout(3000);
        await setupCircuit();
        verdict = await runOnce();
      }
      const rssKb = chromiumVmRssKb();
      console.log('PARLIO_RSS_KB:', rssKb, rssKb > 1048576 ? '(warn >1048576)' : '');
      console.log('PARLIO_VERDICT_c5:', JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-800),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      const serial = String(verdict.serial || '');
      expect(serial).toContain('PARLIO_START');
      expect(serial).toContain('PARLIO_NEW:0');
      expect(serial).toContain('PARLIO_EN:0');
      expect(serial).toContain('PARLIO_TX:0');
      expect(serial).toContain('PARLIO_WAIT:0');
      expect(serial).toContain('PARLIO_DONE');
      expect(rssKb).toBeLessThanOrEqual(2097152);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  }

  // P4 SDIO slave: absent engine-side and guest-side (see header
  // audit) — skip-with-reason, never a faked cell. P4 SDMMC host is
  // proven separately in esp32sim-sweepd3.spec.js (D3); that does not
  // cover this SDIO slave/host row.
  test.skip('openhw-esp32p4 SDIO slave cell (BLOCKED: no SLC slave in esp32p4 engine — no sdio module, no wasm slc_host_push/take P4 arm at pin 3887ce52 — and no IDF sdio_slave driver for P4: SOC_SDIO_SLAVE_SUPPORTED absent, sketch fails to link undefined sdio_slave_initialize; N/A silicon)', async () => {});
});
