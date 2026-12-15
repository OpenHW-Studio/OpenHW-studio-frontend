import { test, expect } from '@playwright/test';

// NRF24L01 register-level adoption (item #8): DISCO_F407VG + one
// openhw-nrf24l01 over SPI1 (PA5/PA6/PA7, CSN=PB13, CE=PB14). The runner
// attaches the engine's synchronous SPI regfile (framing 'nrf24') for the
// instance's discovered CSN pin and suppresses the JS tap reply on that
// CS window (spi_sd pattern), so guest register readbacks answer
// in-transfer. Sketch assertions mirror the node facade probe
// (.pw-scratch-fe/probe_nrf24_sketch.mjs): STATUS seed 0x0E, CONFIG
// 0x08->0x0A write/readback, RF_CH 0x02->0x28, three W_TX_PAYLOAD commits
// latch TX_FULL, FLUSH_TX clears it. Air-pair between TWO modules is
// engine-native now: every nrf24 regfile links with every other at
// registration, so a second openhw-nrf24l01 on the same bus exchanges
// payloads with the first (matched channel+address, TX_DS/RX_DR,
// MAX_RT retain + CE-flush retry) — runner wiring pinned by
// tests/unit/worker/stm32f4-nrf24-air.test.mjs. This single-module
// cell still asserts the lone-node surface (TX_FULL staging, no
// TX_DS): a lone node never attempts transmission. The JS logic's
// RadioEnvironment path remains unpumped (component telemetry only).
// Runner fix this cell pins: setGpioInput must not force input_state on
// guest-output pins (MODER!=00) — engine CS selection reads
// input_state|output_state, so the CSN net's idle HIGH otherwise
// deselects the regfile forever (guest reads 0xFF; node-reproduced via
// gpio.pin.setInput(true), .pw-scratch-fe/probe_nrf24_guest.mjs).
const BOARD = { id: 'f41', type: 'openhw-stm32f4' };

const CODE = `
#include <SPI.h>
static uint8_t X(uint8_t b){return SPI.transfer(b);}
static void wrReg(uint8_t r,uint8_t v){digitalWrite(PB13,LOW);X(0x20|r);X(v);digitalWrite(PB13,HIGH);delay(20);}
static uint8_t rdReg(uint8_t r){digitalWrite(PB13,LOW);X(r);uint8_t v=X(0xFF);digitalWrite(PB13,HIGH);delay(20);return v;}
static uint8_t nopStatus(){digitalWrite(PB13,LOW);uint8_t s=X(0xFF);digitalWrite(PB13,HIGH);delay(20);return s;}
static void hex2(uint8_t v){if(v<16)Serial.print("0");Serial.print(v,HEX);}
void setup(){Serial.begin(9600);Serial.println("NRF_RDY");
pinMode(PB13,OUTPUT);pinMode(PB14,OUTPUT);digitalWrite(PB13,HIGH);digitalWrite(PB14,LOW);
SPI.begin();SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));delay(100);
Serial.print("NRF_STATUS:");hex2(nopStatus());Serial.println();
Serial.print("NRF_CFG:");hex2(rdReg(0x00));Serial.println();
Serial.print("NRF_CH:");hex2(rdReg(0x05));Serial.println();
wrReg(0x00,0x0A);wrReg(0x05,0x28);
Serial.print("NRF_CFG2:");hex2(rdReg(0x00));Serial.println();
Serial.print("NRF_CH2:");hex2(rdReg(0x05));Serial.println();
for(int i=0;i<3;i++){digitalWrite(PB13,LOW);X(0xA0);X(0x41+i);digitalWrite(PB13,HIGH);delay(20);}
digitalWrite(PB14,HIGH);delay(50);digitalWrite(PB14,LOW);
Serial.print("NRF_TXFULL:");Serial.println(nopStatus()&1);
digitalWrite(PB13,LOW);X(0xE1);digitalWrite(PB13,HIGH);delay(20);
Serial.print("NRF_FLUSH:");hex2(nopStatus());Serial.println();
Serial.println("NRF_DONE");}
void loop(){Serial.println("NRF_TICK");delay(1000);}
`;

test('F407VG NRF24L01 register read/write + TX FIFO (SPI1 regfile)', async ({ page }) => {
  test.setTimeout(420000);
  let backendCompiles = 0;
  await page.route('**/api/compile**', (route) => { backendCompiles += 1; return route.abort(); });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  page.on('pageerror', (e) => console.log(`NRF24 PAGEERR: ${String(e.message).slice(0, 300)}`));
  await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
  await page.waitForTimeout(10000);
  const attempt = async () => {
    const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), {
      components: [BOARD, { id: 'nrf24', type: 'openhw-nrf24l01', attrs: {}, x: 480, y: 120 }],
      wires: [
        { from: 'f41:PA5', to: 'nrf24:SCK' }, { from: 'f41:PA7', to: 'nrf24:MOSI' },
        { from: 'f41:PA6', to: 'nrf24:MISO' }, { from: 'f41:PB13', to: 'nrf24:CSN' },
        { from: 'f41:PB14', to: 'nrf24:CE' }, { from: 'f41:3V3', to: 'nrf24:VCC' },
        { from: 'f41:GND.1', to: 'nrf24:GND' },
      ],
      code: CODE, librariesTxt: '',
    });
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    return page.evaluate(() => window.OpenHWE2E.run({
      forMs: 120000, serialNeedle: 'NRF_DONE', selectTelemetry: ['nrf24'], telemetryMode: 'detail',
    }));
  };
  let verdict;
  try {
    verdict = await attempt();
  } catch (err) {
    // HMR/reload destroyed the context mid-run (stm32f4-components pattern):
    // recover once by replaying on the remounted hook.
    if (!/Execution context was destroyed|navigat/i.test(String(err?.message || ''))) throw err;
    console.log(`NRF24 RECOVER: ${String(err.message).slice(0, 120)}`);
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
    await page.waitForTimeout(8000);
    verdict = await attempt();
  }
  const compile = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
  const serial = String(verdict.serial || '');
  console.log(`NRF24 pass=${verdict.pass} reasons=${JSON.stringify(verdict.reasons || [])} compile=${compile?.compileSource}/${compile?.fqbn} backendCompiles=${backendCompiles}`);
  console.log(`NRF24 serial=${JSON.stringify(serial.slice(0, 1200))}`);
  expect(verdict.ok).toBe(true);
  expect(verdict.pass, JSON.stringify(verdict.reasons)).toBe(true);
  expect(compile?.compileSource, `compileSource fallback=${compile?.compilerFallback?.code}`).toBe('browser');
  expect(backendCompiles).toBe(0);
  for (const m of ['NRF_STATUS:0E', 'NRF_CFG:08', 'NRF_CH:02', 'NRF_CFG2:0A', 'NRF_CH2:28', 'NRF_TXFULL:1', 'NRF_FLUSH:0E']) {
    expect(serial, `missing marker ${m}`).toContain(m);
  }
  await page.evaluate(() => window.OpenHWE2E.stop());
  await page.waitForTimeout(1500);
});
