import { test, expect } from '@playwright/test';

// Virtual-component cells for the ⏳ MCPWM and ADC-continuous rows
// (FEATURES.md).
// MCPWM: IDF5 mcpwm timer+operator+comparator+generator drives a 50 Hz /
// 1500 us servo pulse on a GPIO; the host servo model decodes pulse width
// and angle from the pin edges (live telemetry sampled mid-run, same
// pattern as esp32-actuators.spec.js). 1500 us -> ~92.7 deg (SG90 map in
// ServoLogic). Guest serial is only the setup receipt; the verdict is the
// servo model's measured pwmPulseUs/angle.
// ADC continuous: IDF5 adc_continuous (DIGI) driver reads the wired
// potentiometer (host analog pump -> bridge_adc_set, same host truth as
// the one-shot chips cells); asserted guest values are the measured
// 12-bit conversions of the mid-rail pot.
//
// Env: VIRT_ONLY=mcpwm|adccont  VIRT_CHIP=esp32|s3|c6|cam|sc

const ONLY = process.env.VIRT_ONLY || '';
const CHIP_ONLY = process.env.VIRT_CHIP || '';
const pick = (list) => list.filter((c) => !CHIP_ONLY || c.key === CHIP_ONLY);

const MCPWM_CHIPS = [
  { key: 'esp32', type: 'openhw-esp32', pin: 18 },
  { key: 'sc', type: 'openhw-esp32sc', pin: 18 },
  { key: 's3', type: 'openhw-esp32s3', pin: 18 },
  { key: 'c6', type: 'openhw-esp32c6', pin: 18 },
  { key: 'cam', type: 'openhw-esp32-cam', pin: 16 },
];

const mcpwmCodeFull = (pin) => [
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

// ADC continuous per chip: {adcPin wired to pot, ADC1 channel index}
// classic ADC1 CH2=GPIO2; S3 ADC1 CH2=GPIO3? -> use CH1=GPIO2 on S3;
// C3 ADC1 CH2=GPIO2; C6 ADC1 CH2=GPIO2? (C6 ADC1 channels GPIO0..5, ch2=GPIO2);
// CAM classic CH6=GPIO34 (only ADC1-only breakout) — ADC2 cont. not used.
const ADC_CHIPS = [
  { key: 'esp32', type: 'openhw-esp32', pin: 2, unit: 1, chan: 2 },
  { key: 'sc', type: 'openhw-esp32sc', pin: 2, unit: 1, chan: 2 },
  { key: 's3', type: 'openhw-esp32s3', pin: 2, unit: 1, chan: 1 },
  { key: 'c3', type: 'openhw-esp32c3', pin: 2, unit: 1, chan: 2 },
  { key: 'c6', type: 'openhw-esp32c6', pin: 2, unit: 1, chan: 2 },
  { key: 'cam', type: 'openhw-esp32-cam', pin: 34, unit: 1, chan: 6 },
];

const adcCode = (c) => [
  '#include "esp_adc/adc_continuous.h"',
  `#define ADC_UNIT_USED ${c.unit === 1 ? 'ADC_UNIT_1' : 'ADC_UNIT_2'}`,
  `#define ADC_CHAN_USED ADC_CHANNEL_${c.chan}`,
  'static adc_continuous_handle_t h=NULL;',
  'void setup(){Serial.begin(115200);Serial.println("ADC_CONT_READY");',
  'adc_continuous_handle_cfg_t hc={.max_store_buf_size=1024,.conv_frame_size=256,.flags={.flush_pool=1}};',
  'esp_err_t e=adc_continuous_new_handle(&hc,&h);Serial.print("AC_NEW:");Serial.println(e==ESP_OK?1:0);',
  // IDF5.5 adc_continuous_config rejects bit_width outside
  // [SOC_ADC_DIGI_MIN_BITWIDTH, SOC_ADC_DIGI_MAX_BITWIDTH] (12 here);
  // unset (0) failed every chip with "ADC bitwidth not supported".
  `static adc_digi_pattern_config_t pat={.atten=ADC_ATTEN_DB_12,.channel=ADC_CHAN_USED,.unit=ADC_UNIT_USED,.bit_width=12};`,
  'adc_continuous_config_t cc={.pattern_num=1,.adc_pattern=&pat,.sample_freq_hz=20000,.conv_mode=ADC_UNIT_USED==1?ADC_CONV_SINGLE_UNIT_1:ADC_CONV_SINGLE_UNIT_2,.format=ADC_DIGI_OUTPUT_FORMAT_TYPE1};',
  'e=adc_continuous_config(h,&cc);Serial.print("AC_CFG:");Serial.println(e==ESP_OK?1:0);',
  'e=adc_continuous_start(h);Serial.print("AC_START:");Serial.println(e==ESP_OK?1:0);}',
  'static int errShown=0;',
  // read_parse handles per-chip TYPE1/TYPE2 packing (ESP32=TYPE1, others TYPE2).
  'void loop(){adc_continuous_data_t out[32];uint32_t n=0;esp_err_t e=adc_continuous_read_parse(h,out,32,&n,200);',
  'if(e!=ESP_OK&&errShown<3){Serial.print("AC_READ_ERR:");Serial.println((int)e);errShown++;}',
  'if(e==ESP_OK){for(uint32_t i=0;i<n;i++){if(out[i].channel==' + c.chan + '){Serial.print("ADC_CONT:");Serial.println((int)out[i].raw_data);break;}}}delay(300);}',
].join('\n');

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

test.describe('virt MCPWM servo pulse (ESP32/SC/S3/C6/CAM)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of pick(MCPWM_CHIPS)) {
    test(`MCPWM 1500us servo pulse on ${c.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'mcpwm', 'VIRT_ONLY filter');
      const setup = await page.evaluate(({ t, pin, code }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board', type: t, attrs: {}, x: 100, y: 100 },
          { id: 'srv1', type: 'openhw-servo', attrs: {}, x: 420, y: 120 },
        ],
        wires: [
          { from: `board:${pin}`, to: 'srv1:SIG' },
          { from: 'board:5V', to: 'srv1:VCC' },
          { from: 'board:GND', to: 'srv1:GND' },
        ],
        code,
      }), { t: c.type, pin: c.pin, code: mcpwmCodeFull(c.pin) });
      expect(setup.ok).toBe(true);
      const runP = page.evaluate(() => window.OpenHWE2E.run({
        forMs: 45000, selectTelemetry: ['srv1'], serialNeedle: 'MCPWM_RUNNING', telemetryMode: 'detail',
      }));
      const rows = await sampleServo(page);
      const verdict = await runP;
      console.log('VIRT_MCPWM', c.key, JSON.stringify({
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
});

test.describe('virt ADC continuous DIGI (all chips)', () => {
  test.setTimeout(420000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  for (const c of pick(ADC_CHIPS)) {
    test(`ADC continuous reads pot on ${c.type}`, async ({ page }) => {
      test.skip(ONLY && ONLY !== 'adccont', 'VIRT_ONLY filter');
      const setup = await page.evaluate(({ t, pin, code }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'board', type: t, attrs: {}, x: 100, y: 100 },
          { id: 'pot1', type: 'openhw-potentiometer', attrs: {}, x: 420, y: 120 },
        ],
        wires: [
          { from: `board:${pin}`, to: 'pot1:SIG' },
          { from: 'board:3V3', to: 'pot1:1' },
          { from: 'board:GND', to: 'pot1:2' },
        ],
        code,
      }), { t: c.type, pin: c.pin, code: adcCode(c) });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 60000, selectTelemetry: ['pot1'], serialNeedle: 'ADC_CONT:', telemetryMode: 'detail',
      }));
      console.log('VIRT_ADC_CONT', c.key, JSON.stringify({
        ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
        serial: String(verdict.serial || '').slice(0, 600),
      }));
      expect(verdict.ok).toBe(true);
      expect(verdict.pass).toBe(true);
      // verdict.serial is capped to the first 4000 chars; conversion values
      // stream past it — read the snapshot tail (full recent serial).
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot());
      const full = String(snap?.serialText || '') + String(verdict.serial || '');
      console.log('VIRT_ADC_CONT_TAIL', c.key, JSON.stringify({
        hasStart: full.includes('AC_START:1'), err: full.match(/AC_READ_ERR:-?\d+/)?.[0] || null,
        tail: full.slice(-300),
      }));
      expect(full).toContain('AC_START:1');
      const vals = [...full.matchAll(/ADC_CONT:(\d+)/g)].map((m) => Number(m[1]));
      expect(vals.length).toBeGreaterThan(0);
      const mid = vals.slice(2);
      for (const v of mid) { expect(v).toBeGreaterThan(800); expect(v).toBeLessThan(3200); }
      await page.evaluate(() => window.OpenHWE2E.stop());
    });
  }
});
