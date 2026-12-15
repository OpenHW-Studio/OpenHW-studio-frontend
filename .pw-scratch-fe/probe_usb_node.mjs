// Node facade/emulator probe on FE-mirror bytes (v140) — engine innocence check for #1.
// Mirrors engine site/test_usb.mjs sequence exactly, but imports FE mirror copies.
import { readFileSync } from 'node:fs';
const base = new URL('../src/engines/stm32f4-emu/', import.meta.url);
const bindings = await import(new URL('vendor/stm32_periph_wasm.js', base).href);
const { createEmulator } = await import(new URL('emulator.js', base).href);
const svdXml = readFileSync(new URL('vendor/stm32f407.svd', base), 'utf8');
const wasmBytes = new Uint8Array(readFileSync(new URL('vendor/stm32_periph_wasm_bg.wasm', base)));
const firmware = new Uint8Array(readFileSync(new URL('../public/firmware/f4/usb_cdc_test.bin', import.meta.url)));
const sha = await import('node:crypto').then(c => c.createHash('sha256').update(wasmBytes).digest('hex'));
console.log('wasm sha256', sha);
function fail(m){ console.error('USB FAIL: '+m); process.exit(1); }
const eq=(a,b,w)=>{a=Array.from(a);b=Array.from(b); if(a.length!==b.length||a.some((v,i)=>v!==b[i])) fail(`${w}: got [${a}] want [${b}]`);};
const emu = await createEmulator({firmware, bindings, svdXml, wasmInit: wasmBytes});
let uart='';
const step=(n=20000)=>{emu.step(n); uart+=emu.drainUart().toString();};
const waitFor=(m,b=300)=>{for(let i=0;i<b&&!uart.includes(m);i++)step(); if(!uart.includes(m)) fail(`timeout ${m}\n---uart---\n${uart}`);};
const takeIn=(ep,b=300)=>{for(let i=0;i<b;i++){const st=bindings.usb_in_status(ep); if(st===2)fail(`EP${ep} STALL`); if(st===1)return bindings.usb_take_in(ep); step();} fail(`timeout IN EP${ep}\n${uart}`);};
waitFor('USB init done'); bindings.usb_reset(); waitFor('USBRST'); bindings.usb_enumerated(); waitFor('ENUMDNE');
const setupXfer=s=>{bindings.usb_inject_setup(Uint8Array.from(s)); return takeIn(0);};
const statusOut=(b=200)=>{bindings.usb_inject_out(0,new Uint8Array(0)); for(let i=0;i<b;i++)step();};
let blob=setupXfer([0x80,0x06,0x00,0x01,0x00,0x00,0x40,0x00]); eq(blob.slice(0,18),[18,1,0,2,2,0,0,64,0x83,4,0x40,0x57,0,2,1,2,3,1],'device desc'); statusOut();
blob=setupXfer([0x80,0x06,0x00,0x02,0x00,0x00,0xFF,0x00]); if(blob.length!==67)fail('cfg len '+blob.length); statusOut();
blob=setupXfer([0x80,0x06,0x00,0x03,0x00,0x00,0xFF,0x00]); eq(blob.slice(0,4),[4,3,9,4],'lang'); statusOut();
bindings.usb_inject_setup(Uint8Array.from([0x80,0x06,0x09,0x03,0x00,0x00,0xFF,0x00]));
let saw=false; for(let i=0;i<400&&!saw;i++){if(bindings.usb_in_status(0)===2)saw=true; else step();} if(!saw)fail('no STALL');
waitFor('USB stall set'); waitFor('USB stall clear'); for(let i=0;i<400;i++)step();
if(bindings.usb_in_status(0)===2)fail('stall stuck');
blob=setupXfer([0x00,0x05,0x05,0x00,0x00,0x00,0x00,0x00]); if(blob.length!==0)fail('SET_ADDRESS not ZLP');
blob=setupXfer([0x00,0x09,0x01,0x00,0x00,0x00,0x00,0x00]); waitFor('USB enum done');
blob=setupXfer([0x21,0x22,0x03,0x00,0x00,0x00,0x00,0x00]);
bindings.usb_inject_setup(Uint8Array.from([0x21,0x20,0,0,7,0,0,0])); bindings.usb_inject_out(0,Uint8Array.from([0x00,0xC2,0x01,0x00,0x00,0x00,0x08]));
blob=takeIn(0);
for(const round of [[72,101,108,108,111,85,83,66],[87,111,114,108,100,33,33,33]]){bindings.usb_inject_out(1,Uint8Array.from(round)); eq(takeIn(1,400),round,'echo');}
waitFor('USB echo OK'); waitFor('USB done');
console.log('---UART---\n'+uart);
console.log('USB PASS (FE-mirror Node probe)');
emu.close(); process.exit(0);
