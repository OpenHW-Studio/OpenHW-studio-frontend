// Real-guest bisect: Arduino spi3 sketch (DISCO_F407VG) through the FE
// mirror facade with runner-identical wiring. Variant arg: full|notb|noirq|notaps
import { readFileSync } from 'fs';
import * as bindings from '/home/danish1075/Documents/stm32 F4/site/vendor/stm32_periph_wasm.js';
import { STM32F4 } from '/home/danish1075/Documents/stm32 F4/site/stm32f4.js';
const MIRROR = '/home/danish1075/Documents/stm32 F4/site/vendor/';
const svdXml = readFileSync(MIRROR + 'stm32f407.svd', 'utf8');
const wasmBytes = new Uint8Array(readFileSync(MIRROR + 'stm32_periph_wasm_bg.wasm'));
const firmware = new Uint8Array(readFileSync(new URL('./spi3build/spi3sketch.ino.bin', import.meta.url).pathname));
const variant = process.argv[2] || 'full';

const rfInitMfrc = new Array(128).fill(0); rfInitMfrc[0x37] = 0x92;
const rfInitNrf = [0x08, 0x3F, 0x03, 0x03, 0x03, 0x02, 0x0E, 0x0E];
const tapSpec = (cs) => ({ peripheral: 'SPI1', cs, onByte: () => {}, onTransfer: () => {} });

const opts = {
  firmware, bindings, svdXml, wasmInit: wasmBytes, chip: 'stm32f407',
  enable_irqs: variant !== 'noirq',
  tb: variant !== 'notb', tbMinRun: 600,
  ext_devices: {
    spi_sd: [{ peripheral: 'SPI1', blocks: 8192, cs: 'PC6' }],
    spiRegfiles: [
      { peripheral: 'SPI1', cs: 'PA4', size: 128, init: rfInitMfrc, status: 0, framing: 0 },
      { peripheral: 'SPI1', cs: 'PB13', size: 32, init: rfInitNrf, status: 0, framing: 'nrf24' },
    ],
  },
};
if (variant !== 'notaps') opts.spi = [tapSpec('PB13'), tapSpec('PB15'), tapSpec('PC6'), tapSpec('PC7')];

const mcu = await STM32F4.create(opts);
let serial = '';
const collect = (b) => { serial += typeof b === 'number' ? String.fromCharCode(b) : Buffer.from(b).toString('latin1'); };
try { mcu.usart1.onData = collect; } catch {}
try { mcu.usart.onData = collect; } catch {}
for (let i = 0; i < 250 && !serial.includes('SPI3_DONE'); i++) mcu.execute(200000);
console.log(`[${variant}] serial=${JSON.stringify(serial.slice(0, 400))}`);
const ok = /MFRC_VER:(91|92)/i.test(serial) && /NRF_STATUS:0E/i.test(serial) && /CC_VER:14/i.test(serial);
console.log(ok ? `GUEST-${variant} PASS` : `GUEST-${variant} FAIL`);
mcu.close();
process.exit(ok ? 0 : 1);
