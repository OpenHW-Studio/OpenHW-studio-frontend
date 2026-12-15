// A engine-innocence probe: FE-mirror v141 emulator + ENGINE usbhost.js
// (kind hid|msc) + engine guest firmware bins (read-only paths).
// Usage: node probe_usb_kind_node.mjs hid|msc
import { readFileSync } from 'node:fs';
const kind = process.argv[2] || 'hid';
const ENG = '/home/danish1075/Documents/stm32 F4';
const base = new URL('../src/engines/stm32f4-emu/', import.meta.url);
const bindings = await import(new URL('vendor/stm32_periph_wasm.js', base).href);
const { createEmulator } = await import(new URL('emulator.js', base).href);
const { createUsbHost } = await import('file://' + ENG + '/site/usbhost.js');
const svdXml = readFileSync(new URL('vendor/stm32f407.svd', base), 'utf8');
const wasmBytes = new Uint8Array(readFileSync(new URL('vendor/stm32_periph_wasm_bg.wasm', base)));
const fwPath = kind === 'msc' ? `${ENG}/firmware/usb_msc_test/usb_msc_test.bin` : `${ENG}/firmware/usb_hid_test/usb_hid_test.bin`;
const firmware = new Uint8Array(readFileSync(fwPath));
const emu = await createEmulator({ firmware, bindings, svdXml, wasmInit: wasmBytes });
const host = createUsbHost(bindings, { kind });
let uart = '';
const doneMark = kind === 'msc' ? 'USB msc done' : 'USB hid done';
for (let i = 0; i < 6000 && !uart.includes(doneMark); i++) {
  emu.step(20000);
  uart += emu.drainUart().toString();
  host.frame(uart);
}
console.log('---UART---\n' + uart);
console.log(uart.includes(doneMark) ? `USB-${kind.toUpperCase()} PASS (engine usbhost + FE-mirror v141)` : `USB-${kind.toUpperCase()} FAIL: no "${doneMark}"`);
emu.close();
process.exit(uart.includes(doneMark) ? 0 : 1);
