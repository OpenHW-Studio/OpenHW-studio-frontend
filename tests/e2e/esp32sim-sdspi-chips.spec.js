import { test, expect } from '@playwright/test';

// SD card over SPI on ESP32-S3 / C3 / C6 / C5 (esp32sim runner chips).
// Same proven raw CMD24/CMD17 recipe as esp32-sdspi.spec.js (classic,
// matrix ✅) and esp32-cam-sdspi.spec.js (CAM, matrix ✅), re-pinned to
// the remappable SPI.begin(12,13,14,15) used by esp32sim-chips.spec.js
// MAX7219 cells on all three chips: SCK=12, MISO=13, MOSI=14, CS=15.
// The card is the openhw-sd-card host component; the in-engine
// synchronous SD SPI slave (esp32sim_bridge_spi_slave_set) answers the
// guest. Assertions are the guest's byte-exact readback (SD_BAD) plus
// the init response needles — never loosened.
function sdCode(csPin) {
  return '#include <SPI.h>\n'
    + 'uint8_t X(uint8_t b){return SPI.transfer(b);}\n'
    + 'uint8_t cmd(uint8_t i,uint32_t a,uint8_t c){X(0x40|i);X(a>>24);X(a>>16);X(a>>8);X(a);uint8_t r=X(c);for(int k=0;k<64&&r==0xFF;k++)r=X(0xFF);return r;}\n'
    + `void setup(){Serial.begin(115200);Serial.println("SD_READY");pinMode(${csPin},OUTPUT);digitalWrite(${csPin},HIGH);SPI.begin(12,13,14,15);SPI.beginTransaction(SPISettings(250000,MSBFIRST,SPI_MODE0));digitalWrite(${csPin},HIGH);for(int i=0;i<10;i++)X(0xFF);digitalWrite(${csPin},LOW);X(0xFF);delay(5);\n`
    + 'uint8_t r=0xFF;for(int t=0;t<10&&r==0xFF;t++){r=cmd(0,0,0x95);if(r==0xFF){digitalWrite(' + csPin + ',HIGH);X(0xFF);digitalWrite(' + csPin + ',LOW);X(0xFF);}}Serial.print("R0:");Serial.println(r,HEX);\n'
    + 'r=cmd(8,0x1AA,0x87);Serial.print("R8:");Serial.println(r,HEX);for(int i=0;i<4;i++){Serial.print(X(0xFF),HEX);Serial.print(" ");}Serial.println("");\n'
    + 'for(int t=0;t<100;t++){cmd(55,0,0xFF);r=cmd(41,0x40000000,0xFF);if(r==0)break;}Serial.print("R41:");Serial.println(r,HEX);\n'
    + `r=cmd(58,0,0xFF);Serial.print("R58:");Serial.println(r,HEX);for(int i=0;i<4;i++)X(0xFF);digitalWrite(${csPin},HIGH);X(0xFF);Serial.println("SD_INIT");\n`
    + `digitalWrite(${csPin},LOW);r=cmd(24,1,0xFF);Serial.print("R24:");Serial.println(r,HEX);X(0xFF);X(0xFE);for(int i=0;i<512;i++)X(i&0xFF);X(0xFF);X(0xFF);uint8_t dr=0xFF;for(int k=0;k<64&&dr==0xFF;k++)dr=X(0xFF);Serial.print("DR:");Serial.println(dr,HEX);while(X(0xFF)==0)X(0xFF);digitalWrite(${csPin},HIGH);X(0xFF);Serial.println("SD_WROTE");\n`
    + `digitalWrite(${csPin},LOW);r=cmd(17,1,0xFF);Serial.print("R17:");Serial.println(r,HEX);uint8_t tok=0xFF;for(int k=0;k<1000&&tok==0xFF;k++)tok=X(0xFF);Serial.print("TOK:");Serial.println(tok,HEX);int bad=0;if(tok==0xFE){for(int i=0;i<512;i++){uint8_t b=X(0xFF);if(b!=(i&0xFF))bad++;}X(0xFF);X(0xFF);}else bad=9999;digitalWrite(${csPin},HIGH);X(0xFF);Serial.print("SD_BAD:");Serial.println(bad);Serial.println("SD_DONE");}\n`
    + 'void loop(){delay(1000);}\n';
}

const CHIPS = [
  { key: 's3', type: 'openhw-esp32s3' },
  { key: 'c3', type: 'openhw-esp32c3' },
  { key: 'c6', type: 'openhw-esp32c6' },
  // C5 (added 2026-12-14 sweep): backend compiles esp32:esp32:esp32c5
  // (arduino-esp32 core 3.3.10 board exists; FE FQBN map routes it) and
  // pin f09555bf's engine models the C5 strap/boot-mode decode
  // (esp32c5/src/periph.rs decode_boot_mode, floating pads high =
  // SPI-boot row), unlike the a4f5f315 pin whose ROM stopped at
  // USB_BOOT. Same TOK:FE / SD_BAD:0 asserts as S3/C3/C6 — if the app
  // still never runs, this cell fails loudly on the serial truth.
  { key: 'c5', type: 'openhw-esp32c5' },
];
const ONLY = process.env.ESP32SIM_SD_SPI_ONLY || '';
const CASES = ONLY ? CHIPS.filter((c) => c.key === ONLY) : CHIPS;

for (const chip of CASES) {
  test.describe(`SD card over SPI (${chip.key})`, () => {
    test.setTimeout(300000);
    test.beforeEach(async ({ page }) => {
      await page.route('**/api/**', async (route) => {
        const url = route.request().url();
        if (url.includes('/compile')) return route.continue();
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      });
    });

    test(`${chip.type} writes and reads back a raw block`, async ({ page }) => {
      await page.addInitScript(() => {
        window.localStorage.setItem('openhw-tour-completed', 'true');
      });
      page.on('pageerror', (e) => console.log('SDSPI_PAGEERROR:', String(e.message || e).slice(0, 300)));
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      await page.waitForTimeout(2000);
      const setup = await page.evaluate(({ code, type }) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'esp1', type, attrs: {}, x: 100, y: 100 },
          { id: 'sd1', type: 'openhw-sd-card', attrs: {}, x: 450, y: 120 },
        ],
        wires: [
          { from: 'esp1:14', to: 'sd1:MOSI' },
          { from: 'esp1:13', to: 'sd1:MISO' },
          { from: 'esp1:12', to: 'sd1:SCK' },
          { from: 'esp1:15', to: 'sd1:CS' },
          { from: 'esp1:3V3', to: 'sd1:VCC' },
          { from: 'esp1:GND.1', to: 'sd1:GND' },
          { from: 'esp1:GND.2', to: 'sd1:CD' },
        ],
        code,
      }), { code: sdCode(15), type: chip.type });
      expect(setup.ok).toBe(true);
      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, selectTelemetry: ['sd1'], serialNeedle: 'SD_DONE', telemetryMode: 'detail',
      }));
      expect(verdict.ok).toBe(true);
      console.log(`SDSPI-${chip.key} verdict:`, JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
      console.log(`SDSPI-${chip.key} serial:`, (verdict.serial || '').slice(0, 600));
      expect(verdict.pass).toBe(true);
      const serial = verdict.serial || '';
      expect(serial).toContain('SD_INIT');
      expect(serial).toContain('TOK:FE');
      expect(serial).toContain('SD_BAD:0');
      expect(serial).toContain('SD_DONE');
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  });
}
