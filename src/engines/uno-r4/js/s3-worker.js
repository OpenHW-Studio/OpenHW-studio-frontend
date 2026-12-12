// s3-worker.js — ESP32-S3 coprocessor side of the dual-engine session.
// Runs in its own Worker (browser) / worker_thread (Node):
//   1. a real esp32sim ESP32-S3 instance (bare board `none`, 240 MHz),
//      optionally loaded with host-supplied coprocessor firmware
//      images (bootloader/partitions/app kinds per esp32sim_load), and
//   2. the WiFiS3 modem protocol endpoint (js/modem.js) that the RA
//      guest's WiFiS3 library actually speaks to over SCI1.
// Gateway operations (scan/TCP/DNS) are relayed to the host session,
// which owns real sockets (Node) or a platform gateway (browser).
//
// Host protocol (uno-r4-rpc/1):
//   in : {type:'init', wasm:ArrayBuffer, board?, flashMb?, firmware?:
//         [{kind,data}], s3BleElf?, bleForward?} |
//        {type:'runUntil', targetCycles} |
//        {type:'modemRx', bytes, vtimeUs} | {type:'gwResult', id, ok,
//         value} | {type:'console', text} | {type:'close'}
//   out: {type:'ready', hz, booted, firmwareLoaded, bleVirtualRc,
//         bleForwardRc, bleForwarding} |
//        {type:'slice', cycles, busyMs, console} |
//        {type:'modemTx', bytes, reqVtimeUs} |
//        {type:'gwCall', id, method, args} | {type:'log', text} |
//        {type:'rpc', cmd, vtimeUs, wallMs, op}

import { S3_SLICE, S3_HZ } from './rpc.js';
import { WifiS3ModemServer } from './modem.js';

const isNode = typeof process !== 'undefined' && !!process.versions?.node && typeof WorkerGlobalScope === 'undefined';
let port = null;
let onPortMessage = null;
if (isNode) {
  const { parentPort } = await import('node:worker_threads');
  port = parentPort;
  port.on('message', (m) => onPortMessage && onPortMessage(m));
} else {
  port = self;
  self.onmessage = (e) => onPortMessage && onPortMessage(e.data);
}
function send(m) { port.postMessage(m); }

let wasm = null, emu = 0, hz = S3_HZ;
let busyMs = 0;
let modem = null;
const gwPending = new Map();
let gwSeq = 0;

const enc = new TextEncoder();
// Shared stateless decoder (non-streaming decode resets per call):
// drainConsole previously allocated a TextDecoder per console line.
const dec = new TextDecoder();
function put(bytes) {
  const p = wasm.esp32sim_alloc(bytes.length);
  new Uint8Array(wasm.memory.buffer, p, bytes.length).set(bytes);
  return p;
}
function withBytes(bytes, f) {
  const p = put(bytes);
  try { return f(p, bytes.length); } finally { wasm.esp32sim_free(p, bytes.length); }
}
function rpc(method, ...args) {
  return new Promise((resolve, reject) => {
    // Bounded in-flight gateway calls: a pipelining guest must not be
    // able to stack unbounded host operations behind the modem.
    if (gwPending.size >= 64) { reject(new Error('gateway in-flight cap')); return; }
    const id = ++gwSeq;
    gwPending.set(id, { resolve, reject });
    send({ type: 'gwCall', id, method, args });
  });
}

function drainConsole(out) {
  if (!emu || !wasm.esp32sim_out_take) return;
  try {
    // esp32sim_out_take is the only staging API (no peek/count export
    // exists in esp32sim.wasm), so this call per run slice stays.
    const n = wasm.esp32sim_out_take(emu);
    let bytes = 0, lines = 0;
    for (let i = 0; i < n; i++) {
      const kind = wasm.esp32sim_out_kind(emu, i), p = wasm.esp32sim_out_ptr(emu, i), len = wasm.esp32sim_out_len(emu, i);
      if (kind !== 1) continue;
      // Cap per-drain console volume (unchanged semantics, per-call
      // counters now that lines append into the caller's array):
      // guest firmware printing unbounded output must not grow
      // worker memory between host drains.
      if (lines >= 256 || bytes + len > 65536) break;
      bytes += len; lines++;
      out.push(dec.decode(new Uint8Array(wasm.memory.buffer, p, len)));
    }
  } catch { /* console drain is best-effort */ }
}

async function init(msg) {
  const imports = { env: {
    host_log: (p, n) => { try { send({ type: 'log', text: dec.decode(new Uint8Array(wasm.memory.buffer, p, n)) }); } catch {} },
    host_jit_compile: () => 0,   // interpreter fallback (esp32sim runs fine)
    host_jit_release: () => {}
  }};
  const mod = await WebAssembly.compile(new Uint8Array(msg.wasm));
  const inst = await WebAssembly.instantiate(mod, imports);
  wasm = inst.exports;
  const boardName = enc.encode(msg.board || 'none');
  emu = withBytes(boardName, (p, n) => wasm.esp32sim_new(p, n, msg.flashMb ?? 4, 0));
  if (!emu) throw new Error('esp32sim_new failed for board ' + (msg.board || 'none'));
  if (wasm.esp32sim_set_jit) { try { wasm.esp32sim_set_jit(emu, 0); } catch {} }
  if (wasm.esp32sim_cpu_hz) hz = wasm.esp32sim_cpu_hz(emu) || hz;
  // BLE virtual controller (optional, host-supplied): s3BleElf is the
  // guest *application* ELF whose symbols locate the VHCI controller
  // hooks (esp32sim_ble_virtual); for packets to flow the same bytes
  // should also be loaded as a kind-4 firmware image above, but
  // forwarding installs from the ELF argument alone (probed: app ELF
  // rc=0 -> forwarding=1; ROM ELF rc=1). bleForward is the forwarding
  // mode (0 off / 1 external-only / 2 Bluedroid-compat); it defaults
  // to 1 when s3BleElf is present. With neither option the historical
  // behaviour is preserved exactly: forward(emu,1) best-effort only
  // when firmware images were loaded, silently.
  // Both calls must happen BEFORE boot; either order works in
  // esp32sim (forward-first is remembered and applied by virtual),
  // we use virtual-then-forward.
  const bleElfBytes = msg.s3BleElf ? new Uint8Array(msg.s3BleElf) : null;
  const bleMode = typeof msg.bleForward === 'number' ? msg.bleForward : (bleElfBytes ? 1 : null);
  let bleVirtualRc = null, bleForwardRc = null, bleForwarding = null;
  function setupBleForwarding(mode) {
    if (bleElfBytes) {
      if (typeof wasm.esp32sim_ble_virtual === 'function') {
        try { bleVirtualRc = withBytes(bleElfBytes, (p, n) => wasm.esp32sim_ble_virtual(emu, p, n)); }
        catch (e) { bleVirtualRc = 1; send({ type: 'log', text: 'esp32sim_ble_virtual threw: ' + (e && e.message || e) }); }
        send({ type: 'log', text: `esp32sim_ble_virtual rc=${bleVirtualRc}` });
      } else {
        send({ type: 'log', text: 'esp32sim_ble_virtual absent in this esp32sim build; BLE forwarding cannot install' });
      }
    }
    if (mode !== null && typeof wasm.esp32sim_ble_forward === 'function') {
      try { bleForwardRc = wasm.esp32sim_ble_forward(emu, mode); }
      catch { bleForwardRc = 1; /* forwarding is best-effort pre-boot */ }
      if (bleElfBytes || typeof msg.bleForward === 'number') {
        send({ type: 'log', text: `esp32sim_ble_forward(${mode}) rc=${bleForwardRc}` });
      }
    }
    if (typeof wasm.esp32sim_ble_forwarding === 'function') {
      try { bleForwarding = wasm.esp32sim_ble_forwarding(emu); } catch { /* best-effort */ }
    }
  }
  // Optional coprocessor firmware images (host-supplied; esp32sim kinds:
  // 0 rom / 1 bootloader / 2 ptable / 3 app / 4 elf / 5 flash).
  let booted = false;
  if (msg.firmware && msg.firmware.length) {
    for (const f of msg.firmware) {
      const rc = withBytes(new Uint8Array(f.data), (p, n) => wasm.esp32sim_load(emu, f.kind, p, n));
      if (rc !== 0) send({ type: 'log', text: `esp32sim_load kind=${f.kind} rc=${rc}` });
    }
    setupBleForwarding(bleMode ?? 1); // legacy: forward(1) after loads, before boot
    booted = wasm.esp32sim_boot(emu, 0) === 0;
    send({ type: 'log', text: `coprocessor firmware boot ${booted ? 'ok' : 'failed'}` });
  } else {
    if (bleElfBytes || bleMode !== null) setupBleForwarding(bleMode ?? 1);
    // Bare S3 (ROM only): cycles advance; the modem endpoint below is
    // what the RA guest talks to. Boot so run/cycles behave normally.
    try { booted = wasm.esp32sim_boot(emu, 0) === 0; } catch { booted = false; }
  }
  // HCI forwarding queue (copies out of wasm memory before next take).
  let hciQueue = [], hciQueueOff = 0, hciQueueBytes = 0;
  function hciFill() {
    const n = wasm.esp32sim_ble_hci_take(emu) || 0;
    for (let i = 0; i < n; i++) {
      const len = wasm.esp32sim_ble_hci_len(emu, i);
      const ptr = wasm.esp32sim_ble_hci_ptr(emu, i);
      if (ptr && len) {
        hciQueue.push(new Uint8Array(wasm.memory.buffer, ptr, len).slice());
        hciQueueBytes += len;
      }
    }
    if (hciQueueBytes > 262144) { hciQueue = []; hciQueueOff = 0; hciQueueBytes = 0; }
  }
  modem = new WifiS3ModemServer({
    scan: () => rpc('scan'),
    connect: (sock, host, portNo) => rpc('connect', sock, host, portNo),
    send: (sock, bytes) => rpc('send', sock, new Uint8Array(bytes)),
    available: (sock) => rpc('available', sock),
    recv: async (sock, max) => new Uint8Array(await rpc('recv', sock, max)),
    close: (sock) => rpc('close', sock),
    dns: (host) => rpc('dns', host),
    udpBegin: (sock, port, addr) => rpc('udpBegin', sock, port, addr),
    udpPoll: (sock) => rpc('udpPoll', sock),
    udpSend: (sock, host, port, bytes) => rpc('udpSend', sock, host, port, new Uint8Array(bytes)),
    udpClose: (sock) => rpc('udpClose', sock),
    tlsConnect: (sock, host, port) => rpc('tlsConnect', sock, host, port),
    serverListen: (sock, port) => rpc('serverListen', sock, port),
    serverAccept: (srv, client) => rpc('serverAccept', srv, client),
    serverEnd: (sock) => rpc('serverEnd', sock),
    // BLE HCI passthrough on the esp32sim instance (bridge builds export
    // esp32sim_ble_hci_* with indexed ptr/len after take(); the plain
    // build may not — then these throw and the modem answers ERROR, a
    // documented missing mechanism: HCI forwarding also needs the
    // virtual-controller application ELF installed via
    // esp32sim_ble_virtual + esp32sim_ble_forward(emu,mode) before
    // boot, which the host supplies via the s3BleElf session option
    // (usually the same bytes also loaded via s3Firmware kind 4);
    // see BLE-ARTIFACT.md.)
    bleHciAvailable: async () => {
      if (!emu || typeof wasm.esp32sim_ble_hci_take !== 'function') throw new Error('ble hci unavailable in this esp32sim build');
      hciFill();
      return hciQueueBytes;
    },
    bleHciRead: async (max) => {
      if (!emu || typeof wasm.esp32sim_ble_hci_take !== 'function') throw new Error('ble hci unavailable in this esp32sim build');
      hciFill();
      const out = new Uint8Array(Math.min(hciQueueBytes, max));
      let o = 0;
      while (o < out.length) {
        const head = hciQueue[0];
        const takeN = Math.min(head.length - hciQueueOff, out.length - o);
        out.set(head.subarray(hciQueueOff, hciQueueOff + takeN), o);
        o += takeN; hciQueueOff += takeN; hciQueueBytes -= takeN;
        if (hciQueueOff >= head.length) { hciQueue.shift(); hciQueueOff = 0; }
      }
      return out;
    },
    bleHciWrite: async (bytes) => {
      if (!emu || typeof wasm.esp32sim_ble_hci_rx_push !== 'function') throw new Error('ble hci unavailable in this esp32sim build');
      const rc = withBytes(new Uint8Array(bytes), (pp, nn) => wasm.esp32sim_ble_hci_rx_push(emu, pp, nn));
      if (rc !== 0) throw new Error('ble hci rx_push rejected rc=' + rc);
    }
  }, {
    mac: msg.mac,
    onTx: (bytes, reqVtimeUs) => send({ type: 'modemTx', bytes, reqVtimeUs }),
    onEvent: (e) => send({ type: 'rpc', ...e })
  });
  send({ type: 'ready', hz, booted, firmwareLoaded: !!(msg.firmware && msg.firmware.length), bleVirtualRc, bleForwardRc, bleForwarding });
}

function runUntil(targetCycles) {
  const t0 = performance.now();
  const consoleLines = [];
  let cycles = emu ? wasm.esp32sim_cycles(emu) : 0;
  // Cap one burst at ~2 ms virtual (480k cycles @240MHz): esp32sim_run
  // blocks the worker, and modem replies must not wait behind long
  // catch-up bursts. The host re-sends on slice reply; S3 cycles may
  // lag RA virtual time at high speeds (modem timestamps come from
  // the RA clock, so the guest-facing path stays timely).
  const capped = Math.min(targetCycles, cycles + 480000);
  while (emu && cycles < capped) {
    const slice = Math.min(S3_SLICE, capped - cycles);
    wasm.esp32sim_run(emu, slice, Date.now());
    cycles = wasm.esp32sim_cycles(emu);
    drainConsole(consoleLines);
  }
  busyMs += performance.now() - t0;
  return { type: 'slice', cycles, busyMs: Math.round(busyMs * 10) / 10, console: consoleLines };
}

onPortMessage = (m) => {
  try {
    switch (m.type) {
      case 'init': init(m).catch((e) => send({ type: 'log', text: 's3 init failed: ' + (e.stack || e) })); break;
      case 'runUntil': send(runUntil(m.targetCycles)); break;
      case 'modemRx': if (modem) modem.feed(new Uint8Array(m.bytes), m.vtimeUs || 0); break;
      case 'gwResult': {
        const p = gwPending.get(m.id);
        if (p) { gwPending.delete(m.id); m.ok ? p.resolve(m.value) : p.reject(new Error(m.error || 'gateway error')); }
        break;
      }
      case 'console': if (emu) withBytes(enc.encode(m.text), (p, n) => wasm.esp32sim_in_text(emu, p, n)); break;
      case 'close': break;
    }
  } catch (e) {
    send({ type: 'log', text: 's3-worker error: ' + (e.stack || e) });
  }
};
