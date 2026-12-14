import { test, expect } from '@playwright/test';

// virt-audio lane: dedicated browser cells for audio components that only
// had bundled catalog-sweep coverage (esp32-catalog-sweep T1/T22) or a
// BLOCKED note (esp32-components i2s inmp441/sph0645):
//  - openhw-pcm5102: classic ESP32 legacy-driver I2S TX -> PCM5102 frame
//    count (catalog T22 drove it via i2s_std on classic, the path its
//    header lists as failing; the proven classic path is esp32-i2s-tx).
//  - openhw-5w-speaker: LEDC tone -> speaker model frequency (exact).
//  - openhw-inmp441: GPIO bit-banged WS/SCK with SD readback. The
//    hardware-I2S-RX path is blocked: the pinned esp32sim wasm bridge
//    exports only esp32sim_bridge_i2s_take/_pcm (TX capture + PCM-source
//    injection), the runner's i2sPcm service has no caller, and the mic
//    model implements no onMicrophoneRequest. This cell proves the
//    model->guest SD pin path only; it does not claim I2S RX.
const PCM_CODE = '#include <driver/i2s.h>\n\n#define I2S_BCK 26\n#define I2S_WS 25\n#define I2S_DOUT 22\n\nvoid sendFrame(uint16_t left, uint16_t right) {\n  uint16_t frame[2] = { left, right };\n  size_t written = 0;\n  i2s_write(I2S_NUM_0, (const char *)frame, sizeof(frame), &written, 1000 / portTICK_PERIOD_MS);\n}\n\nvoid setup() {\n  Serial.begin(115200);\n  Serial.println("I2S_READY");\n  i2s_config_t cfg = {\n    .mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_TX),\n    .sample_rate = 44100,\n    .bits_per_sample = I2S_BITS_PER_SAMPLE_16BIT,\n    .channel_format = I2S_CHANNEL_FMT_RIGHT_LEFT,\n    .communication_format = I2S_COMM_FORMAT_I2S,\n    .intr_alloc_flags = ESP_INTR_FLAG_LEVEL1,\n    .dma_buf_count = 4,\n    .dma_buf_len = 64,\n    .use_apll = false,\n    .tx_desc_auto_clear = true\n  };\n  esp_err_t err = i2s_driver_install(I2S_NUM_0, &cfg, 0, NULL);\n  Serial.print("INSTALL:");\n  Serial.println(err == ESP_OK ? 1 : 0);\n  i2s_pin_config_t pins = {\n    .bck_io_num = I2S_BCK,\n    .ws_io_num = I2S_WS,\n    .data_out_num = I2S_DOUT,\n    .data_in_num = -1\n  };\n  i2s_set_pin(I2S_NUM_0, &pins);\n  for (int f = 0; f < 40; f++) {\n    sendFrame(0x4000, 0xC000);\n  }\n  Serial.println("I2S_FRAMES_SENT");\n}\n\nvoid loop() {\n  sendFrame(0x4000, 0xC000);\n  delay(50);\n}\n';

async function setupPage(page) {
  await page.route('**/api/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/compile')) return route.continue();
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
  });
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
  await page.waitForTimeout(3000);
}

/** Poll one component's live model state N times, 1 s apart (esp32-actuators pattern). */
const sampleLive = (page, id, keys, n, startDelayMs = 12000) => page.evaluate(async ({ id, keys, n, startDelayMs }) => {
  await new Promise((r) => setTimeout(r, startDelayMs));
  const out = [];
  for (let i = 0; i < n; i++) {
    const list = window.OpenHWTelemetry?.getLatestTelemetry?.() || [];
    const st = list.find((x) => x.id === id)?.details?.state || {};
    const cu = list.find((x) => x.id === id)?.details?.custom || {};
    const rec = {};
    for (const k of keys) rec[k] = st[k] !== undefined ? st[k] : cu[k];
    out.push(rec);
    await new Promise((r) => setTimeout(r, 1000));
  }
  return out;
}, { id, keys, n, startDelayMs });

test.describe('ESP32 virt-audio (PCM5102, 5W speaker, INMP441 bitbang)', () => {
  test.setTimeout(600000);
  test.beforeEach(async ({ page }) => { await setupPage(page); });

  test('PCM5102 decodes classic ESP32 I2S TX frames', async ({ page }) => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'pcm1', type: 'openhw-pcm5102', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:25', to: 'pcm1:LCK' },
        { from: 'esp1:26', to: 'pcm1:BCK' },
        { from: 'esp1:22', to: 'pcm1:DIN' },
        { from: 'esp1:3V3', to: 'pcm1:VCC' },
        { from: 'esp1:GND', to: 'pcm1:GND' },
      ],
      code,
    }), PCM_CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 150000, selectTelemetry: ['pcm1'], serialNeedle: 'I2S_FRAMES_SENT', telemetryMode: 'detail',
    }));
    console.log('VAUD PCM verdict:', JSON.stringify({ ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons }));
    console.log('VAUD PCM serial:', JSON.stringify(String(verdict.serial || '').slice(0, 300)));
    console.log('VAUD PCM liveOop:', JSON.stringify((verdict.liveOop || {}).pcm1 || {}).slice(0, 600));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(String(verdict.serial || '')).toContain('INSTALL:1');
    expect(String(verdict.serial || '')).toContain('I2S_FRAMES_SENT');
    const st = (verdict.liveOop || {}).pcm1 || {};
    const frames = Number(st.totalFrameCount || 0);
    console.log('VAUD PCM totalFrameCount:', frames, 'analogVoltages:', JSON.stringify(st.analogVoltages || {}));
    expect(frames).toBeGreaterThan(0);
    // Model math: OUT = (sample/2^31)*1.65 + 1.65; last samples are
    // +0x4000 (L) / -0x4000 (R), so both rails sit at ~1.65 V.
    const av = st.analogVoltages || {};
    if (av.OUTL !== undefined && av.OUTR !== undefined) {
      expect(Math.abs(Number(av.OUTL) - 1.65)).toBeLessThan(0.01);
      expect(Math.abs(Number(av.OUTR) - 1.65)).toBeLessThan(0.01);
    }
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });

  test('5W speaker tracks LEDC tone frequency exactly', async ({ page }) => {
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'spk1', type: 'openhw-5w-speaker', attrs: {}, x: 430, y: 120 },
      ],
      wires: [
        { from: 'esp1:23', to: 'spk1:IN+' },
        { from: 'esp1:GND', to: 'spk1:IN-' },
      ],
      code: [
        'void setup(){ Serial.begin(115200); ledcAttach(23, 2000, 10); ledcWrite(23, 512); Serial.println("SPK_A"); }',
        'void loop(){ ledcWrite(23, 512); delay(200); }',
      ].join('\n'),
    }));
    expect(setup.ok).toBe(true);
    const runP = page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['spk1'], serialNeedle: 'SPK_A', telemetryMode: 'detail',
    }));
    const rows = await sampleLive(page, 'spk1', ['isPlaying', 'frequency'], 14);
    const verdict = await runP;
    const freqs = rows.map((r) => Number(r.frequency) || 0);
    console.log('VAUD SPK rows:', JSON.stringify(rows));
    console.log('VAUD SPK freqs:', JSON.stringify(freqs));
    expect(verdict.ok).toBe(true);
    expect(freqs.filter((f) => f === 2000).length).toBeGreaterThan(2);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });

  test('INMP441 SD bitbang: guest reads toggling data bits', async ({ page }) => {
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32', attrs: {}, x: 100, y: 100 },
        { id: 'mic1', type: 'openhw-inmp441', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:3V3', to: 'mic1:VDD' },
        { from: 'esp1:GND', to: 'mic1:GND' },
        { from: 'esp1:GND', to: 'mic1:L/R' },
        { from: 'esp1:25', to: 'mic1:WS' },
        { from: 'esp1:26', to: 'mic1:SCK' },
        { from: 'esp1:21', to: 'mic1:SD' },
      ],
      code: [
        'void setup(){ Serial.begin(115200); pinMode(25,OUTPUT); pinMode(26,OUTPUT); pinMode(21,INPUT);',
        ' digitalWrite(25,LOW); digitalWrite(26,LOW); Serial.println("MIC_RDY"); }',
        'void loop(){ int ones=0,zeros=0;',
        ' digitalWrite(25,HIGH); delay(1);',
        ' for(int b=0;b<32;b++){ digitalWrite(26,HIGH); delay(1); digitalWrite(26,LOW); delay(1);',
        '  if(digitalRead(21)) ones++; else zeros++; }',
        ' digitalWrite(25,LOW); delay(1);',
        ' for(int b=0;b<32;b++){ digitalWrite(26,HIGH); delay(1); digitalWrite(26,LOW); delay(1); }',
        ' Serial.print("MICW:"); Serial.print(ones); Serial.print(","); Serial.println(zeros); delay(200); }',
      ].join('\n'),
    }));
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: ['mic1'], serialNeedle: 'MIC_RDY', telemetryMode: 'detail',
    }));
    const serial = String(verdict.serial || '');
    console.log('VAUD MIC serial:', JSON.stringify(serial.slice(0, 400)));
    console.log('VAUD MIC liveOop:', JSON.stringify((verdict.liveOop || {}).mic1 || {}).slice(0, 400));
    expect(verdict.ok).toBe(true);
    const words = [...serial.matchAll(/MICW:(\d+),(\d+)/g)].map((m) => ({ ones: +m[1], zeros: +m[2] }));
    console.log('VAUD MIC words:', JSON.stringify(words.slice(0, 10)));
    expect(words.length).toBeGreaterThan(2);
    // SD must carry real data bits both ways (fallback 440 Hz sine sample
    // or mic_buffer), not a stuck line: at least one word has 1-bits and
    // at least one (possibly same) word has 0-bits.
    expect(words.some((w) => w.ones > 0)).toBe(true);
    expect(words.some((w) => w.zeros > 0)).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
  });
});
