import { test, expect } from '@playwright/test';

// ESP32-CAM DHT22 (RMT RX on GPIO4 — a shell pin): the firmware
// bitbangs the DHT start pulse and captures the host sensor's reply
// via RMT RX (core 3.x hal attaches one direction bus per pin — see
// CODE comment in esp32-dht22). Same recipe as the DevKit DHT22 cell,
// re-pinned to the cam shell.
// Start pulse is GPIO-bitbanged, response captured via RMT RX: Arduino
// core 3.x attaches ONE direction bus per pin (rmtInit(RX) detaches the
// TX bus via perimanClearPinBus, and _rmtWrite direction-checks TX), so
// the old rmtWrite-start pattern no-ops on silicon with the pinned core
// (zero TX edges engine-side, RX captures 0 symbols). The bitbang uses
// IDF gpio_set_direction/level, NOT pinMode (core 3.x pinMode detaches
// any non-GPIO bus via perimanClearPinBus). Same wire timings.
const CODE = '#include <esp32-hal-rmt.h>\n#include <driver/gpio.h>\nvoid dread(){gpio_set_direction((gpio_num_t)4,GPIO_MODE_OUTPUT);gpio_set_level((gpio_num_t)4,0);delayMicroseconds(1100);gpio_set_direction((gpio_num_t)4,GPIO_MODE_INPUT);rmt_data_t rx[96];size_t n=96;if(!rmtRead(4,rx,&n,4000)){Serial.println("DHT_RDTIMEOUT");}Serial.print("DHT_NSYM:");Serial.println((int)n);int hi=-1;for(size_t i=0;i+40<n;i++){if(rx[i].duration0==80&&rx[i].level0==0&&rx[i].duration1==80&&rx[i].level1==1){hi=i;break;}}if(hi<0){Serial.println("DHT_NOHDR");return;}uint8_t d[5]={0,0,0,0,0};bool ok=true;for(int i=0;i<40;i++){rmt_data_t s=rx[hi+1+i];if(s.duration0!=50||s.level0!=0||s.level1!=1){ok=false;break;}if(s.duration1>=50)d[i/8]|=(uint8_t)(1<<(7-(i%8)));}if(!ok){Serial.println("DHT_SHAPE");return;}uint8_t ck=(uint8_t)(d[0]+d[1]+d[2]+d[3]);if(ck!=d[4]){Serial.println("DHT_CKSUM");return;}int hum=(d[0]<<8)|d[1];int tmp=(d[2]<<8)|d[3];if(tmp&0x8000)tmp=-(tmp&0x7FFF);Serial.print("DHT_READ DHT_T:");Serial.print(tmp/10);Serial.print(".");Serial.print(abs(tmp%10));Serial.print(" DHT_H:");Serial.print(hum/10);Serial.print(".");Serial.println(hum%10);}\nvoid setup(){Serial.begin(115200);Serial.println("RMTDHT_READY");bool okr=rmtInit(4,RMT_RX_MODE,RMT_MEM_NUM_BLOCKS_1,1000000);Serial.print("INIT_RX:");Serial.println(okr?1:0);gpio_set_pull_mode((gpio_num_t)4,GPIO_PULLUP_ONLY);gpio_set_direction((gpio_num_t)4,GPIO_MODE_INPUT);dread();}\nvoid loop(){delay(15000);dread();}\n';

test.describe('ESP32-CAM DHT22 (RMT on GPIO4)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('cam shell reads DHT22 temp + humidity', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    page.on('pageerror', (err) => console.log('CAM-DHT PAGEERROR:', String(err).slice(0, 300)));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'cam1', type: 'openhw-esp32-cam', attrs: {}, x: 100, y: 100 },
        { id: 'dht1', type: 'openhw-dht22', attrs: { temperature: 27.3, humidity: 61.2 }, x: 450, y: 120 },
      ],
      wires: [
        { from: 'cam1:4', to: 'dht1:DATA' },
        { from: 'cam1:3V3', to: 'dht1:VCC' },
        { from: 'cam1:GND.1', to: 'dht1:GND' },
      ],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['dht1'], serialNeedle: 'DHT_READ', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('CAM-DHT verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('CAM-DHT serial head:', (verdict.serial || '').slice(0, 300));
    expect(verdict.pass).toBe(true);
    const m = /DHT_T:([0-9.\-]+) DHT_H:([0-9.\-]+)/.exec(verdict.serial || '');
    console.log('CAM-DHT values:', m ? m.slice(1) : 'NONE');
    expect(m).toBeTruthy();
    // Live-model proof: the T/H programmed via attrs must decode back exactly.
    expect(verdict.serial || '').toContain('DHT_T:27.3');
    expect(verdict.serial || '').toContain('DHT_H:61.2');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
