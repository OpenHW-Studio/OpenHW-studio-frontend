import { test, expect } from '@playwright/test';

// ESP32 DAC loopback (DevKit): dacWrite(25) drives DAC channel 1 (GPIO25,
// also ADC2 ch8) and the engine routes the channel voltage back into ADC
// conversions on the same pin (ClassicAdc::convert samples dac_outputs()
// on GPIO25/26 when no host source drives the pad). Firmware ramps
// 0/128/255 and reads each step back: proves the DAC + ADC chain with no
// runner bridge.
//
// Stimulus (fixed 2026-12-13): dacWrite(25, v) stays, but the ADC2 ch8
// read is a raw SENS register sequence instead of analogRead(25):
//  - analogRead cannot reach the loopback on Arduino-ESP32 3.3.10:
//    __analogInit attaches the pin via perimanSetPinBus (esp32-hal-adc.c,
//    __analogInit), which deinitializes the previous DAC bus
//    (dacDetachBus -> dac_oneshot_del_channel, esp32-hal-dac.c) and
//    dac_ll_power_down clears the RTCIO pad_dac power bits
//    (dac_ll.h:47-52). A powered-down DAC is tristated on silicon, so
//    the old [0,0,0] was faithful guest behavior.
//  - Building with CONFIG_ADC_DISABLE_DAC_OUTPUT=n is not expressible
//    here: the prebuilt esp32-libs 3.3.10 ships
//    CONFIG_ADC_DISABLE_DAC_OUTPUT=1 (dio_qspi/include/sdkconfig.h:527,
//    compiled into the HAL binary), and the compile service API accepts
//    only code/files/fqbn/builder/libraries_txt/artifacts (no sdkconfig or
//    build-property passthrough), so this spec cannot flip it.
//  - esp_adc/adc_oneshot.h (3.3.10) exposes no DAC-retain option next to
//    adc_oneshot_new_unit/config_channel/read, and that HAL setup
//    path runs under the same baked CONFIG_ADC_DISABLE_DAC_OUTPUT=1.
//  - Raw SENS registers are exactly what adc_oneshot_hal_setup/convert
//    write for ADC2 oneshot (RTC control: SAR2_DIG_FORCE=0,
//    SAR2_PWDET_FORCE=0 per adc_ll.h), minus the CONFIG-gated DAC
//    power-down — the register-level equivalent of a
//    CONFIG_ADC_DISABLE_DAC_OUTPUT=n build. Register map (esp32-libs
//    3.3.10 sens_reg.h): SAR_READ_CTRL2 +0x90 (SENS_SAR2_DATA_INV bit29,
//    SAMPLE_BIT [17:16]), SAR_ATTEN2 +0x38 (ch8 bits [17:16]=11dB),
//    SAR_START_FORCE +0x2c (SAR2_BIT_WIDTH [3:2]=12-bit),
//    SAR_MEAS_START2 +0x94 (EN_PAD_FORCE bit31, MEAS2_START_FORCE bit18,
//    EN_PAD ch8 bit27, START_SAR bit17 rising edge, DONE_SAR bit16,
//    DATA [15:0]); DR_REG_SENS_BASE=0x3ff48800 (reg_base.h:23).
// Assertions below are unchanged from the analogRead version.
const CODE = [
  '#include "soc/sens_reg.h"',
  'static volatile uint32_t *const kCtrl2 = (volatile uint32_t *)SENS_SAR_READ_CTRL2_REG;',
  'static volatile uint32_t *const kStartForce = (volatile uint32_t *)SENS_SAR_START_FORCE_REG;',
  'static volatile uint32_t *const kAtten2 = (volatile uint32_t *)SENS_SAR_ATTEN2_REG;',
  'static volatile uint32_t *const kStart2 = (volatile uint32_t *)SENS_SAR_MEAS_START2_REG;',
  'static int readAdc2Ch8() {',
  '  const uint32_t en = SENS_SAR2_EN_PAD_FORCE | SENS_MEAS2_START_FORCE | (1u << 27);',
  '  *kStart2 = en;',
  '  *kStart2 = en | SENS_MEAS2_START_SAR;',
  '  while (!(*kStart2 & SENS_MEAS2_DONE_SAR)) { }',
  '  int v = (int)(*kStart2 & 0xffffu);',
  '  *kStart2 = en;',
  '  return v;',
  '}',
  'void setup() {',
  '  Serial.begin(115200);',
  '  Serial.println("ESPDAC_READY");',
  '  *kCtrl2 = (*kCtrl2 & ~(SENS_SAR2_DIG_FORCE | SENS_SAR2_PWDET_FORCE | SENS_SAR2_SAMPLE_BIT_M)) | SENS_SAR2_DATA_INV | (3u << SENS_SAR2_SAMPLE_BIT_S);',
  '  *kStartForce = (*kStartForce & ~SENS_SAR2_BIT_WIDTH_M) | (3u << SENS_SAR2_BIT_WIDTH_S);',
  '  *kAtten2 = (*kAtten2 & ~(3u << 16)) | (3u << 16);',
  '}',
  'void loop() {',
  '  int vals[3]; int outs[3] = {0, 128, 255};',
  '  for (int i = 0; i < 3; i++) {',
  '    dacWrite(25, outs[i]);',
  '    delay(50);',
  '    vals[i] = readAdc2Ch8();',
  '  }',
  '  Serial.print("ESPDAC_LOOP:");',
  '  Serial.print(vals[0]); Serial.print(",");',
  '  Serial.print(vals[1]); Serial.print(",");',
  '  Serial.println(vals[2]);',
  '  delay(2000);',
  '}',
].join('\n') + '\n';

test.describe('ESP32 DAC (devkit loopback)', () => {
  test.setTimeout(240000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('DAC staircase reads back monotonically on ADC', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
      ],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, serialNeedle: 'ESPDAC_LOOP:', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('ESPDAC reasons:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('ESPDAC serial head:', (verdict.serial || '').slice(0, 300));
    expect(verdict.pass).toBe(true);
    const m = /ESPDAC_LOOP:(\d+),(\d+),(\d+)/.exec(verdict.serial || '');
    console.log('ESPDAC steps:', m ? m.slice(1) : 'NONE');
    expect(m).toBeTruthy();
    const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
    // 12-bit ADC over 3.3V: 0 -> ~0, 128 -> ~2048, 255 -> ~4095.
    expect(a).toBeLessThan(400);
    expect(b).toBeGreaterThan(1400);
    expect(b).toBeLessThan(2700);
    expect(c).toBeGreaterThan(3600);
    expect(a < b && b < c).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
