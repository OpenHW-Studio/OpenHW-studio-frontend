import { test, expect } from '@playwright/test';

// Virtual-peer cells for the ⏳ TWAI and PCNT rows (FEATURES.md).
// TWAI: same recipe as the green classic cells (esp32-twai.spec.js RX +
// esp32-twai-tx.spec.js TX) — runner board attr canPeer:1 injects one
// standard frame/s (0x123) and surfaces guest TX as HOST_TWAI_TX: on the
// serial tap. Asserted per chip with the real IDF twai driver.
// PCNT: IDF5 new driver (driver/pcnt_unit.h) — guest pulses a GPIO wired
// board-to-self into the PCNT edge input; the count the guest reads back
// is the measured value asserted here (no host model involved, engine
// PCNT+matrix routing is the unit under test, per esp32-pcnt precedent).
//
// Env: VIRT_ONLY=twai|pcnt  VIRT_CHIP=s3|c3|c6|cam

const ONLY = process.env.VIRT_ONLY || '';
const CHIP_ONLY = process.env.VIRT_CHIP || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

// Per-chip TWAI pin pairs (tx,rx). Classic/S3/CAM keep the proven 21/22;
// C3 has no GPIO22 and C6 shell wiring uses 4/5 (engine TWAI is reached
// through the runner can peer, pins only configure the guest driver).
const TWAI_CHIPS = [
  { key: 's3', type: 'openhw-esp32s3', tx: 4, rx: 5 },
  { key: 'c3', type: 'openhw-esp32c3', tx: 4, rx: 5 },
  { key: 'c6', type: 'openhw-esp32c6', tx: 4, rx: 5 },
  { key: 'cam', type: 'openhw-esp32-cam', tx: 21, rx: 22 },
];

// Combined RX+TX sketch (one run per chip proves both directions):
// install+start, transmit id 0x123 once (peer surfaces HOST_TWAI_TX:),
// then listen for the peer's 1/s injected 0x123 frame (TWAI_RX:).
const twaiTxCode = (tx, rx) => [
  '#include "driver/twai.h"',
  `void setup(){Serial.begin(115200);Serial.println("TWAI_TX_READY");twai_general_config_t g=TWAI_GENERAL_CONFIG_DEFAULT((gpio_num_t)${tx},(gpio_num_t)${rx},TWAI_MODE_NORMAL);twai_timing_config_t t=TWAI_TIMING_CONFIG_500KBITS();twai_filter_config_t f=TWAI_FILTER_CONFIG_ACCEPT_ALL();if(twai_driver_install(&g,&t,&f)==ESP_OK){Serial.println("TWAI_DRV_OK");}else{Serial.println("TWAI_DRV_FAIL");return;}if(twai_start()==ESP_OK){Serial.println("TWAI_START_OK");}else{Serial.println("TWAI_START_FAIL");return;}twai_message_t txm;txm.identifier=0x123;txm.extd=0;txm.rtr=0;txm.data_length_code=4;txm.data[0]=0xDE;txm.data[1]=0xAD;txm.data[2]=0xBE;txm.data[3]=0xEF;for(int i=0;i<20;i++){if(twai_transmit(&txm,pdMS_TO_TICKS(200))==ESP_OK){Serial.println("TWAI_TX_OK:291");break;}Serial.println("TWAI_TX_RETRY");delay(500);}}`,
  'void loop(){twai_message_t m;if(twai_receive(&m,pdMS_TO_TICKS(100))==ESP_OK){Serial.print("TWAI_RX:id=");Serial.print(m.identifier);Serial.print(",dlc=");Serial.print(m.data_length_code);Serial.print(",b0=");Serial.println(m.data[0]);}delay(200);}',
].join('\n');

const PCNT_CODE = [
  '#include "driver/pulse_cnt.h"',
  'static pcnt_unit_handle_t unit=NULL;',
  'void setup(){Serial.begin(115200);Serial.println("PCNT_READY");pinMode(12,OUTPUT);digitalWrite(12,LOW);',
  'pcnt_unit_config_t uc={};uc.low_limit=-1000;uc.high_limit=1000;',
  'esp_err_t e=pcnt_new_unit(&uc,&unit);Serial.print("PCNT_NEW:");Serial.println(e==ESP_OK?1:0);',
  'pcnt_chan_config_t cc={};cc.edge_gpio_num=13;cc.level_gpio_num=-1;',
  'pcnt_channel_handle_t ch=NULL;e=pcnt_new_channel(unit,&cc,&ch);Serial.print("PCNT_CH:");Serial.println(e==ESP_OK?1:0);',
  'pcnt_channel_set_edge_action(ch,PCNT_CHANNEL_EDGE_ACTION_INCREASE,PCNT_CHANNEL_EDGE_ACTION_HOLD);',
  'pcnt_channel_set_level_action(ch,PCNT_CHANNEL_LEVEL_ACTION_KEEP,PCNT_CHANNEL_LEVEL_ACTION_KEEP);',
  'pcnt_unit_enable(unit);pcnt_unit_clear_count(unit);pcnt_unit_start(unit);Serial.println("PCNT_ARMED");}',
  'void loop(){for(int i=0;i<5;i++){digitalWrite(12,HIGH);delay(40);digitalWrite(12,LOW);delay(40);}int v=0;pcnt_unit_get_count(unit,&v);Serial.print("PCNT_COUNT:");Serial.println(v);delay(1000);}',
].join('\n');

const PCNT_CHIPS = [
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'c6', type: 'openhw-esp32c6' },
  { key: 'cam', type: 'openhw-esp32-cam' },
];

async function setupPage(page) {
  page.on('pageerror', (e) => console.log('VIRT_PAGEERROR:', String(e.message || e).slice(0, 300)));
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

async function runSketch(page, type, attrs, code, needle, forMs = 90000) {
  const setup = await page.evaluate(({ t, a, c }) => window.OpenHWE2E.setupCircuit({
    components: [{ id: 'esp1', type: t, attrs: a, x: 100, y: 100 }],
    wires: [],
    code: c,
  }), { t: type, a: attrs, c: code });
  expect(setup.ok).toBe(true);
  const verdict = await page.evaluate(({ ms, nd }) => window.OpenHWE2E.run({
    forMs: ms, serialNeedle: nd, telemetryMode: 'detail',
  }), { ms: forMs, nd: needle });
  console.log('VIRT_RUN', type, JSON.stringify({
    ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
    serial: String(verdict.serial || '').slice(0, 600),
  }));
  expect(verdict.ok).toBe(true);
  expect(verdict.pass).toBe(true);
  return verdict;
}

test.describe('virt TWAI via canPeer virtual peer (S3/C3/C6/CAM)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of pick(TWAI_CHIPS)) {
    test(`TWAI RX+TX via virtual peer on ${chip.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'twai', 'VIRT_ONLY filter');
      // Run window must cover both the TX setup burst and a peer injection
      // (peer injects 0x123 DEADBEEF once per second once armed).
      const verdict = await runSketch(page, chip.type, { canPeer: 1 }, twaiTxCode(chip.tx, chip.rx), 'TWAI_RX:id=291', 120000);
      expect(verdict.serial || '').toContain('TWAI_START_OK');
      expect(verdict.serial || '').toContain('TWAI_TX_OK:291');
      const m = /HOST_TWAI_TX:id=(\d+)/.exec(verdict.serial || '');
      expect(m).toBeTruthy();
      expect(Number(m[1])).toBe(291);
      expect(verdict.serial || '').toContain('TWAI_RX:id=291,dlc=4,b0=222');
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});

test.describe('virt PCNT pulse counting (S3/C6/CAM)', () => {
  test.setTimeout(360000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const chip of pick(PCNT_CHIPS)) {
    test(`PCNT counts looped pulses on ${chip.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'pcnt', 'VIRT_ONLY filter');
      const setup = await page.evaluate((type) => window.OpenHWE2E.setupCircuit({
        components: [{ id: 'esp1', type, attrs: {}, x: 100, y: 100 }],
        wires: [{ from: 'esp1:12', to: 'esp1:13' }],
        code: [
          '#include "driver/pulse_cnt.h"',
          'static pcnt_unit_handle_t unit=NULL;',
          'void setup(){Serial.begin(115200);Serial.println("PCNT_READY");pinMode(12,OUTPUT);digitalWrite(12,LOW);',
          'pcnt_unit_config_t uc={};uc.low_limit=-1000;uc.high_limit=1000;',
          'esp_err_t e=pcnt_new_unit(&uc,&unit);Serial.print("PCNT_NEW:");Serial.println(e==ESP_OK?1:0);',
          'pcnt_chan_config_t cc={};cc.edge_gpio_num=13;cc.level_gpio_num=-1;',
          'pcnt_channel_handle_t ch=NULL;e=pcnt_new_channel(unit,&cc,&ch);Serial.print("PCNT_CH:");Serial.println(e==ESP_OK?1:0);',
          'pcnt_channel_set_edge_action(ch,PCNT_CHANNEL_EDGE_ACTION_INCREASE,PCNT_CHANNEL_EDGE_ACTION_HOLD);',
          'pcnt_channel_set_level_action(ch,PCNT_CHANNEL_LEVEL_ACTION_KEEP,PCNT_CHANNEL_LEVEL_ACTION_KEEP);',
          'pcnt_unit_enable(unit);pcnt_unit_clear_count(unit);pcnt_unit_start(unit);Serial.println("PCNT_ARMED");}',
          'void loop(){for(int i=0;i<5;i++){digitalWrite(12,HIGH);delay(40);digitalWrite(12,LOW);delay(40);}int v=0;pcnt_unit_get_count(unit,&v);Serial.print("PCNT_COUNT:");Serial.println(v);delay(1000);}',
        ].join('\n'),
      }), chip.type);
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, serialNeedle: 'PCNT_COUNT:', telemetryMode: 'detail',
      }));
      console.log('VIRT_PCNT', chip.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 600),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      expect(verdict.serial || '').toContain('PCNT_NEW:1');
      expect(verdict.serial || '').toContain('PCNT_CH:1');
      const counts = [...(verdict.serial || '').matchAll(/PCNT_COUNT:(-?\d+)/g)].map((m) => Number(m[1]));
      expect(counts.length).toBeGreaterThan(0);
      expect(counts[counts.length - 1]).toBeGreaterThanOrEqual(5);
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
