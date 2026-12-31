/**
 * sbcemu-runner.ts — opt-in Raspberry Pi 4 B (Linux) board on sbc-emu WASM.
 *
 * This is a SECOND Pi 4 mode, not a replacement for `rp4a` (Pyodide). It boots
 * a real AArch64 Linux guest from a small machine snapshot in a Web Worker,
 * streams the guest's UART to the host console, and bridges four host hooks
 * exported by sbc-emu to ordinary OpenHW component models:
 *
 *   GPIO17 output  -> wired LED model       (`sbc_gpio_level`)
 *   GPIO27 input   <- wired button model    (`sbc_gpio_input`)
 *   BME280 I2C     <- host sensor values    (`sbc_set_sensor`)
 *   MCP3008 SPI    <- host analogue value   (`sbc_set_adc`)
 *
 * Every bridge is OPT-IN: with no matching components wired the engine still
 * boots and streams serial, but no host-sampling work is done per tick. The
 * snapshot is a 15 MB resume of a BusyBox Pi kernel with the IIO modules
 * already loaded, so there is no ~160 s cold boot here.
 *
 * Engine bytes are fetched from the repo-pinned mirrors under
 * /vendor/board-engines/sbc-emu and /wasm/sbc-emu (see src/engines/sbc-emu).
 */
import { ArmRunnerBase, ArmEngineHooks } from './arm-runner-base.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';
import type { ComponentContext, EngineAdapter } from '@openhw/emulator';
import { GatewayLink, resolveGatewayUrl } from '../net/gateway-link.ts';

const WASM_URL = '/vendor/board-engines/sbc-emu/sbc-emu.wasm';
const SNAPSHOT_URL = '/wasm/sbc-emu/rp4b-periph.snap';
/** Pi 3 B snapshot (sbcemu-pi3-runner): plain BusyBox guest, no SD card.
 *  Produced with the native CLI (`--board pi3b --model 3b --smp 1`,
 *  script `save`) — see src/engines/sbc-emu/README.md. Its HTTPS is
 *  BusyBox-internal TLS only (no OpenSSL in the snapshot initramfs). */
const PI3_SNAPSHOT_URL = '/wasm/sbc-emu/pi3.snap';
const PI3_MODEL_3B = 1; // bcm2837::Model::ALL index: 0=3B+, 1=3B, 2=3A+, 3=Zero2W
const PI3_RAM_MB = 1024;
/** A 32 MiB FAT image with a marker file, served from the repo-pinned mirror. */
const DISK_URL = '/wasm/sbc-emu/rp4b-sd.img';
/** Pinned image is 32 MiB = 65536 sectors; the bytes are fetched lazily. */
const DISK_SECTORS = 65536;
const RAM_MB = 512;
const STEP_BUDGET = 2_000_000;

/**
 * Repo-pinned engine bytes never change during a session. Cache them at
 * module scope so the second run in the same worker skips the network, and
 * fetch the 32 MiB SD card ASYNCHRONOUSLY (in parallel with wasm + snapshot)
 * instead of doing a synchronous XHR inside the guest's first disk read.
 * The sync XHR stalled the simulation worker for the whole download.
 */
const ASSET_CACHE = new Map<string, Promise<ArrayBuffer>>();
function cachedArrayBuffer(url: string): Promise<ArrayBuffer> {
  let p = ASSET_CACHE.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`${url.split('/').pop()}: ${r.status}`);
      return r.arrayBuffer();
    });
    // A failed fetch must not poison the cache for a later retry.
    p.catch(() => { if (ASSET_CACHE.get(url) === p) ASSET_CACHE.delete(url); });
    ASSET_CACHE.set(url, p);
  }
  return p;
}
const diskBytes = (): Promise<Uint8Array> =>
  cachedArrayBuffer(DISK_URL).then((buf) => new Uint8Array(buf));
// Start the card transfer as soon as this runner module is imported, so it
// overlaps worker startup instead of adding to boot latency.
if (typeof fetch === 'function') void diskBytes().catch(() => { /* loadFirmware reports */ });

const PIN_MAP = [
  'EN', 'VP', 'VN', '34', '35', '32', '33', '25', '26', '27', '14', '12', '13', 'GND.2', 'VIN',
  '23', '22', '1', '3', '21', '19', '18', '5', '17', '16', '4', '2', '15', 'GND.1', '3V3',
];

type Wired = { inst: any; pinId: string; boardPin: string };

function pinNumber(pinId: string): number | null {
  const m = /^(?:GPIO|GP|D)?(\d+)$/i.exec(String(pinId || '').trim());
  return m ? Number(m[1]) : null;
}

/** Numeric sensor fields exposed by host component models (BME280/BMP180/DHT…). */
function sensorField(inst: any, names: string[]): number | null {
  const sources: any[] = [];
  try { sources.push(inst?.state); } catch { /* ignore */ }
  try { if (typeof inst?.getSyncState === 'function') sources.push(inst.getSyncState()); } catch { /* ignore */ }
  try { if (typeof inst?.getRichState === 'function') sources.push(inst.getRichState()); } catch { /* ignore */ }
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const n of names) {
      const v = Number((src as any)[n]);
      if (Number.isFinite(v)) return v;
    }
  }
  return null;
}

class SbcEmuEngine implements ArmEngineHooks {
  private ex: any = null;
  private t0 = 0;
  private rx: number[] = [];
  private tx: number[] = [];
  /** Board GPIO numbers the guest can drive (published to host models). */
  private outputPins = new Set<number>();
  /** Board GPIO numbers a host model can drive (injected into the guest). */
  private inputPins = new Set<number>();
  // Last value pushed into the guest for each host model. Every tick used to
  // re-push unchanged values (up to 3 wasm crossings per sensor), which is
  // pure overhead on the 12 ms tick path.
  private inputInsts: Array<{ inst: any; pin: number; last?: number }> = [];
  private sensorInsts: Array<{ inst: any; last: [number | null, number | null, number | null] }> = [];
  private analogEndpoints: Array<{ inst: any; pin: number; epPin: string; ch: number; last?: number }> = [];
  private i2cEndpoints: Wired[] = [];
  private spiEndpoints: Wired[] = [];
  private i2cInstalled = false;
  private i2cAddrs: number[] = [];
  private lastStats = 0;
  // Gateway uplink (sbc_net_frame import): raw Ethernet frames to/from the
  // OpenHW gateway in this boot's own room. The guest NIC is put into the
  // engine's pure-L2 bridge mode only while the socket is up, so with no
  // gateway running the guest keeps its stock isolated local network.
  private gwLink: GatewayLink | null = null;
  private gwUp = false;
  private gwBridged = false;
  private gwIp = '';
  private netIngress: Uint8Array[] = [];
  private lastInsns = 0;
  private jitSlots: number[] = [];
  private jitFree: number[] = [];
  stats = { insns: 0, simNs: 0, wallMs: 0, ready: false, bootMs: 0, mips: 0 };

  constructor(private readonly owner: SbcEmuRunner) {}

  /** Bytes of the pinned SD image; guest writes stay in sbc-emu's overlay. */
  private disk: Uint8Array = new Uint8Array(0);

  /** Host telemetry line on the UART stream (labelled, like SBCSTAT). */
  private gwTelemetry(text: string): void {
    this.tx.push(...new TextEncoder().encode(`[SBCNET ${text}]\r\n`));
  }

  /** Open the gateway WebSocket for this boot (own room per boot). Never
   *  blocks: frames queue bounded in GatewayLink while it connects. */
  private openGateway(): void {
    if (this.gwLink || typeof WebSocket !== 'function') return;
    // 128-bit random room id: the sessionId is the room's only
    // credential (the gateway must not let another guest guess/join
    // this boot's isolated room), so Date.now()+Math.random is not enough.
    const rb = new Uint8Array(16);
    (globalThis.crypto?.getRandomValues(rb) ?? rb.fill(0x5b));
    const room = `sbc-rp4b-${Date.now().toString(36)}-${Array.from(rb, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    try {
      const link = new GatewayLink(resolveGatewayUrl(), room, {
        onFrame: (frame) => {
          if (frame.length <= 4096 && this.netIngress.length < 512) this.netIngress.push(frame);
        },
        onStatus: (s) => {
          if (s.ip && s.ip !== this.gwIp) {
            this.gwIp = s.ip;
            this.gwTelemetry(`ip=${s.ip} room=${room}`);
          }
          this.gwUp = !!s.up;
          this.applyGatewayBridge();
        },
      });
      this.gwLink = link;
      link.open();
    } catch { /* gateway is opt-in infrastructure; its absence is isolated mode */ }
  }

  /** Enable/disable the engine's gateway bridge to match socket state. */
  private applyGatewayBridge(): void {
    const ex = this.ex;
    if (!ex || typeof ex.sbc_net_bridge !== 'function') return;
    const want = this.gwUp;
    if (want === this.gwBridged) return;
    try { ex.sbc_net_bridge(want ? 1 : 0); } catch { return; }
    this.gwBridged = want;
    this.gwTelemetry(want ? 'gateway up — guest NIC bridged (gateway DHCP/DNS/NAT)' : 'gateway offline — guest network isolated again');
  }

  /** The engine's `sbc_net_frame` import, called from inside `sbc_run`:
   *  sends the guest frames wasm packed at `ptr` (u16 LE len + bytes each)
   *  and copies queued gateway replies back into the same buffer. */
  private netFrame(n: number, ptr: number): number {
    if (!this.ex) return 0;
    try {
      if (n > 0 && this.gwLink) {
        const m = this.mem();
        let p = ptr >>> 0;
        for (let i = 0; i < n; i++) {
          const len = m[p] | (m[p + 1] << 8); p += 2;
          if (len) this.gwLink.send(m.slice(p, p + len));
          p += len;
        }
      }
      let got = 0, dst = ptr >>> 0, room = 64 * 1024;
      const m = this.mem();
      while (this.netIngress.length && got < 256) {
        const f = this.netIngress[0];
        if (2 + f.length > room) break;
        m[dst] = f.length & 0xff; m[dst + 1] = (f.length >> 8) & 0xff;
        m.set(f, dst + 2);
        dst += 2 + f.length; room -= 2 + f.length; got++;
        this.netIngress.shift();
      }
      // The wasm parse bound is in BYTES written, not frames (returning the
      // frame count truncated every reply to its first `count` bytes).
      return dst - (ptr >>> 0);
    } catch { return 0; }
  }

  async loadFirmware(_firmware: string, _boardType: string): Promise<void> {
    this.t0 = performance.now();
    const isPi3 = String(_boardType || '').includes('pi3');
    // All pinned assets are fetched in parallel and memoized. The card
    // used to be fetched with a synchronous XHR on the first guest disk read,
    // which blocked the simulation worker for the whole 32 MiB transfer.
    // Pi3 mode: snapshot only (no SD card image, sectors=0 on restore).
    const [wasm, snapshot, card] = await Promise.all([
      cachedArrayBuffer(WASM_URL),
      cachedArrayBuffer(isPi3 ? PI3_SNAPSHOT_URL : SNAPSHOT_URL),
      diskBytes(), // memoized module preload; unused in Pi3 mode (no card)
    ]);
    this.disk = card;
    const env = {
      // Serve the pinned image; sbc-emu applies guest-written sectors from its
      // own in-memory overlay (no host write callback exists in the C ABI).
      sbc_disk_read: (lba: number, count: number, ptr: number) => {
        // No synchronous network I/O on the tick path: the card arrived
        // during boot alongside the wasm and snapshot.
        const dst = ptr >>> 0;
        const from = Math.floor(lba) * 512;
        const len = Math.floor(count) * 512;
        new Uint8Array(this.ex.memory.buffer).set(
          this.disk.subarray(from, Math.min(from + len, this.disk.length)), dst,
        );
      },
      // Mirrors web/worker.js: each compiled block becomes one tiny wasm module.
      sbc_jit_compile: (ptr: number, len: number) => this.jitCompile(ptr, len),
      sbc_jit_reset: () => this.jitReset(),
      sbc_host_now_ms: () => performance.now() - this.t0,
      // Gateway uplink pump (present in the rebuilt engine; harmless if a
      // pinned older wasm does not import it).
      sbc_net_frame: (n: number, ptr: number) => this.netFrame(n, ptr),
    };
    // Start connecting to the gateway in parallel with the asset fetch so
    // the room is up by the guest's first network frame.
    this.openGateway();
    const { instance } = await WebAssembly.instantiate(wasm, { env });
    this.ex = instance.exports;
    // The snapshot was taken with one core; sbc_restore builds the same
    // machine (local network) when smp() is 1. Pi3 snapshots restore via
    // sbc_restore_pi3(model, ramMb, sectors=0, snap, len) with no SD card.
    this.ex.sbc_smp(1);
    const bytes = new Uint8Array(snapshot);
    const ptr = this.ex.sbc_alloc(bytes.length) >>> 0;
    new Uint8Array(this.ex.memory.buffer).set(bytes, ptr);
    if (isPi3) {
      if (this.ex.sbc_restore_pi3(PI3_MODEL_3B, PI3_RAM_MB, 0, ptr, bytes.length) !== 0) {
        throw new Error('sbc-emu: Pi 3 B snapshot restore failed');
      }
    } else if (this.ex.sbc_restore(RAM_MB, DISK_SECTORS, ptr, bytes.length) !== 0) {
      throw new Error('sbc-emu: Pi 4 B snapshot restore failed');
    }
    this.ex.sbc_jit(1);
    // The restored snapshot's network lost its host-side bridge flags:
    // bridge it now if the gateway socket is already up.
    this.applyGatewayBridge();
    this.discoverHostHooks();
    this.stats.ready = true;
    this.stats.bootMs = performance.now() - this.t0;
  }

  private mem(): Uint8Array { return new Uint8Array(this.ex.memory.buffer); }

  private jitCompile(ptr: number, len: number): number {
    try {
      const mod = new WebAssembly.Module(this.mem().slice(ptr >>> 0, (ptr >>> 0) + len));
      const table = this.ex.__indirect_function_table;
      const inst = new WebAssembly.Instance(mod, { env: { memory: this.ex.memory, table } });
      const idx = this.jitFree.length ? this.jitFree.pop()! : table.grow(1);
      table.set(idx, inst.exports.f);
      this.jitSlots.push(idx);
      return idx;
    } catch { return -1; }
  }

  private jitReset(): void {
    const table = this.ex?.__indirect_function_table;
    if (!table) return;
    for (const idx of this.jitSlots) { try { table.set(idx, null); } catch { /* ignore */ } this.jitFree.push(idx); }
    this.jitSlots = [];
  }

  /** Discover wired host models once at boot; without these the hooks stay inert. */
  private discoverHostHooks(): void {
    // The GPIO ABI takes ARBITRARY pin numbers: every wired board GPIO can be
    // sampled as an output, and every host-driven input can be injected. This
    // is what makes bit-banged I2C/SPI/OneWire/DHT components reachable from
    // a Linux userspace script toggling sysfs GPIO lines.
    const INPUT_ONLY = /button|switch|keypad|potentiometer|slide-pot|joystick|encoder|pir|sensor|thermistor|photoresistor|ldr|ntc|soil|raindrop|dht|ds18/i;
    const SENSOR = /bme|bmp|dht|sensor|thermistor|ntc|soil|raindrop|ldr|photodiode|photoresistor/i;
    const ANALOG = /potentiometer|joystick|ldr|ntc|thermistor|soil|raindrop|photoresistor|photodiode|analog/i;
    const endpoints = this.owner.wiredBoardEndpoints();
    const seenInput = new Set<string>();
    for (const e of endpoints) {
      const pin = pinNumber(e.boardPin);
      if (pin === null) continue;
      const type = String(e.inst?.type || '');
      if (INPUT_ONLY.test(type)) {
        this.inputPins.add(pin);
        const key = `${e.inst?.id || ''}:${pin}`;
        if (!seenInput.has(key)) { seenInput.add(key); this.inputInsts.push({ inst: e.inst, pin, last: NaN }); }
      } else {
        this.outputPins.add(pin);
      }
      if (typeof e.inst?.getPinVoltage === 'function' && ANALOG.test(type)) {
        let ch = pin < 8 ? pin : this.analogEndpoints.length % 8;
        this.analogEndpoints.push({ inst: e.inst, pin, epPin: e.pinId, ch, last: NaN });
      }
    }
    for (const e of endpoints) {
      const type = String(e.inst?.type || '');
      if (SENSOR.test(type) && !this.sensorInsts.some((s) => s.inst === e.inst)) {
        this.sensorInsts.push({ inst: e.inst, last: [null, null, null] });
      }
    }
    const seenI2c = new Set<string>();
    const seenSpi = new Set<string>();
    for (const e of endpoints) {
      const key = `${e.inst?.id || ''}:${e.pinId}`;
      if (typeof e.inst?.onI2CStart === 'function' && !seenI2c.has(key)) {
        seenI2c.add(key); this.i2cEndpoints.push(e);
      }
      if (typeof e.inst?.onSPIByte === 'function' && !seenSpi.has(key)) { seenSpi.add(key); this.spiEndpoints.push(e); }
    }
  }

  /** Install host reply bytes once the engine and endpoints are live. */
  private installI2cReplies(): void {
    if (this.i2cInstalled || !this.ex || typeof this.ex.sbc_i2c_reply !== 'function') return;
    this.i2cInstalled = true;
    for (const e of this.i2cEndpoints) {
      const raw0 = e.inst?.state?.i2cAddress ?? e.inst?.attrs?.i2cAddress ?? e.inst?.manifest?.attrs?.i2cAddress ?? '0x50';
      const raw = raw0 && typeof raw0 === 'object' ? (raw0.value ?? raw0.default ?? '0x50') : raw0;
      const addr = Number.parseInt(String(raw), 0) & 0x7f;
      const text = String(e.inst?.state?.datetime ?? e.inst?.state?.temperature ?? 'RP4B_I2C');
      const bytes = new TextEncoder().encode(text.slice(0, 32));
      const ptr = this.ex.sbc_alloc(bytes.length) >>> 0;
      new Uint8Array(this.ex.memory.buffer).set(bytes, ptr);
      this.ex.sbc_i2c_reply(1, addr, ptr, bytes.length);
      this.i2cAddrs.push(addr);
    }
  }

  /** Push host model values into the emulated SoC. No-op unless a model is wired. */
  private pumpHostHooks(): void {
    if (!this.ex) return;
    this.installI2cReplies();
    // Digital inputs: buttons/switches publish state; analogue models publish
    // a pin voltage. -1 releases the line so the BCM2711 pull decides.
    for (const ep of this.inputInsts) {
      // Every component inherits BaseComponent.getPinVoltage (0 for unknown
      // pins), so NEVER use it to override a button/switch's own state here.
      // Analogue models are handled by the MCP3008 loop below.
      const s = ep.inst?.state || {};
      const high = !!(s.pressed ?? s.on ?? s.closed ?? (s.value === true || s.value === '1' || s.value === 1)) ? 1 : -1;
      if (ep.last === high) continue;
      ep.last = high;
      this.ex.sbc_gpio_input(ep.pin, high);
    }
    for (const ep of this.sensorInsts) {
      const temp = sensorField(ep.inst, ['temperature', 'temp', 'temperatureC', 'temperature_c']);
      const rawPressure = sensorField(ep.inst, ['pressure', 'pressurePa', 'pressure_hpa']);
      // BMP180-family models publish pascals; BME280's IIO input is hPa.
      const pressure = rawPressure !== null && rawPressure > 5000 ? rawPressure / 100 : rawPressure;
      const humidity = sensorField(ep.inst, ['humidity', 'humidityRH', 'humidity_rh']);
      if (temp !== null && ep.last[0] !== temp) { ep.last[0] = temp; this.ex.sbc_set_sensor(0, temp); }
      if (pressure !== null && ep.last[1] !== pressure) { ep.last[1] = pressure; this.ex.sbc_set_sensor(1, pressure); }
      if (humidity !== null && ep.last[2] !== humidity) { ep.last[2] = humidity; this.ex.sbc_set_sensor(2, humidity); }
    }
    for (const ep of this.analogEndpoints) {
      let volts = Number(ep.inst?.getPinVoltage?.(ep.epPin));
      if (!Number.isFinite(volts) || volts <= 0) {
        for (const p of ['SIG', 'A0', 'p2', '2', 'WIPER', 'HORZ', 'VERT', 'OUT', 'AO']) {
          try { const v = Number(ep.inst.getPinVoltage(p)); if (Number.isFinite(v) && v > 0) { volts = v; break; } } catch { /* next */ }
        }
      }
      if (!Number.isFinite(volts)) continue;
      const clamped = Math.min(3.3, Math.max(0, volts));
      if (ep.last === clamped) continue;
      ep.last = clamped;
      this.ex.sbc_set_adc(ep.ch, clamped);
    }
  }

  private pinLabelOf(inst: any, pin: number): string {
    const ep = this.analogEndpoints.find((a) => a.inst === inst && a.pin === pin);
    return ep?.epPin || 'SIG';
  }

  /** Generic I2C capture → host component callbacks. */
  private drainI2c(): void {
    const ex = this.ex;
    if (!ex || typeof ex.sbc_i2c_take !== 'function') return;
    const n = ex.sbc_i2c_take();
    if (!n || !this.i2cEndpoints.length) return;
    const buf = this.mem().slice(ex.sbc_i2c_ptr() >>> 0, (ex.sbc_i2c_ptr() >>> 0) + n);
    let o = 0;
    while (o + 3 <= buf.length) {
      const captured = buf[o++];
      const len = buf[o] | (buf[o + 1] << 8); o += 2;
      const data = buf.slice(o, o + len); o += len;
      for (const ep of this.i2cEndpoints) {
        const raw0 = ep.inst?.state?.i2cAddress ?? ep.inst?.attrs?.i2cAddress ?? ep.inst?.manifest?.attrs?.i2cAddress ?? captured;
        const raw = raw0 && typeof raw0 === 'object' ? (raw0.value ?? raw0.default ?? captured) : raw0;
        const addr = Number.parseInt(String(raw), 0) || captured;
        try { ep.inst.onI2CStart?.(addr, false); } catch { /* ignore */ }
        for (const b of data) { try { ep.inst.onI2CByte?.(addr, b); } catch { /* ignore */ } }
        try { ep.inst.onI2CStop?.(addr); } catch { /* ignore */ }
      }
    }
  }

  /** Generic SPI capture → host component callbacks. */
  private drainSpi(): void {
    const ex = this.ex;
    if (!ex || typeof ex.sbc_spi_take !== 'function') return;
    const n = ex.sbc_spi_take();
    if (!n || !this.spiEndpoints.length) return;
    const buf = this.mem().slice(ex.sbc_spi_ptr() >>> 0, (ex.sbc_spi_ptr() >>> 0) + n);
    let o = 0;
    while (o + 2 <= buf.length) {
      const len = buf[o] | (buf[o + 1] << 8); o += 2;
      const data = buf.slice(o, o + len); o += len;
      for (const b of data) for (const ep of this.spiEndpoints) {
        try { ep.inst.onSPIByte?.(b); } catch { /* ignore */ }
      }
    }
  }

  stepBudget(budget: number): number {
    const ex = this.ex;
    if (!ex) return 0;
    // Guest RX: batch through the new ABI export when available (one wasm
    // crossing per tick instead of one per byte), else use the stock hook.
    if (this.rx.length) {
      if (typeof ex.sbc_uart_inject === 'function') {
        const batch = Uint8Array.from(this.rx.splice(0, Math.min(this.rx.length, ex.sbc_uart_room?.() || 256)));
        const ptr = ex.sbc_alloc(batch.length) >>> 0;
        this.mem().set(batch, ptr);
        ex.sbc_uart_inject(ptr, batch.length);
      } else {
        while (this.rx.length && ex.sbc_uart_room()) ex.sbc_uart_in(this.rx.shift()!);
      }
    }
    const before = ex.sbc_insns();
    ex.sbc_run(Math.min(budget, STEP_BUDGET), (performance.now() - this.t0) * 1e6);
    this.pumpHostHooks();
    this.drainI2c();
    this.drainSpi();
    const n = ex.sbc_uart_take();
    if (n) {
      const p = ex.sbc_uart_ptr() >>> 0;
      const text = new TextDecoder().decode(this.mem().slice(p, p + n));
      for (const ch of text) this.tx.push(ch.charCodeAt(0) & 0xff);
    }
    const insns = ex.sbc_insns();
    this.stats.insns = insns;
    const wall = performance.now() - this.t0;
    this.stats.wallMs = wall;
    // Guest wall clock from the engine itself (virtual ns, monotonic). Sampled
    // every tick so the host pace store sees a smooth sim-ms/wall-ms stream —
    // the runtime pill divides this by the speed setting. One wasm crossing
    // per 8 ms tick is negligible; do NOT fold this into the 2 s log block.
    this.stats.simNs = ex.sbc_now_ns();
    // Host telemetry, clearly labelled: guest bytes never contain this prefix.
    if (wall - this.lastStats >= 2000) {
      const mips = (insns - this.lastInsns) / ((wall - this.lastStats) * 1e3);
      this.stats.mips = mips;
      const gw = this.gwLink?.getStats();
      this.tx.push(...new TextEncoder().encode(`[SBCSTAT insns=${insns} simNs=${Math.round(this.stats.simNs)} mips=${mips.toFixed(2)} nettx=${gw?.txPackets ?? 0} netrx=${gw?.rxPackets ?? 0} ingq=${this.netIngress.length} bridged=${this.gwBridged ? 1 : 0}]\r\n`));
      this.lastInsns = insns; this.lastStats = wall;
    }
    return Math.max(1, Math.floor(insns - before));
  }

  drainUartOut(): number[] { return this.tx.splice(0, this.tx.length); }
  injectUartByte(value: number): void { if (this.rx.length < 4096) this.rx.push(value & 0xff); }
  isHalted(): boolean { return false; }

  sampleGpioOut(pinId: string): { level: number; driving: boolean } | null {
    const pin = pinNumber(pinId);
    if (pin === null || !this.outputPins.has(pin) || !this.ex) return null;
    return { level: this.ex.sbc_gpio_level(pin) ? 1 : 0, driving: true };
  }

  popGpioEdges(): Array<{ pin: number; high: boolean; cycle: number }> {
    const ex = this.ex;
    const out: Array<{ pin: number; high: boolean; cycle: number }> = [];
    if (!ex || typeof ex.sbc_gpio_edges_take !== 'function') return out;
    for (const pin of this.outputPins) {
      const n = ex.sbc_gpio_edges_take(pin);
      if (!n) continue;
      const p = ex.sbc_gpio_edges_ptr() >>> 0;
      const buf = this.mem().slice(p, p + n);
      for (let o = 0; o + 9 <= buf.length; o += 9) {
        const ns = Number(buf.readBigUInt64LE(o));
        out.push({ pin, high: buf[o + 8] !== 0, cycle: Math.round(ns * 0.016) });
      }
    }
    return out;
  }

  setGpioInput(pinId: string, high: boolean): void {
    const pin = pinNumber(pinId);
    if (pin === null || !this.inputPins.has(pin) || !this.ex) return;
    // The base runner's generic input pump calls this with the component's
    // pin voltage; buttons/switches have none (BaseComponent returns 0), so
    // their HIGH state would be overwritten every tick. pumpHostHooks owns
    // these pins from the model state instead.
    if (this.inputInsts.some((i) => i.pin === pin)) return;
    this.ex.sbc_gpio_input(pin, high ? 1 : 0);
  }

  close(): void {
    this.running = false;
    try { this.gwLink?.close(); } catch { /* ignore */ }
    this.gwLink = null;
    this.netIngress = [];
  }
  private running = true;
}

/**
 * SbcEmuEngineAdapter — Phase 2 EngineAdapter (UNIFIED-API-PLAN §5) over
 * the ArmRunnerBase bus services; legacy handles are re-installed FROM
 * this adapter with identical behavior.
 *
 * Persistence backing = memory: the Pi 4 guest's SD writes land in
 * sbc-emu's in-engine sector overlay (the pinned disk image serves as
 * the read-only seed; there is no host write callback in the C ABI).
 * The Pi 3 subclass (sbcemu-pi3-runner.ts) filters 'persistence' out —
 * its snapshot restores with sectors=0 and attaches no card at all.
 * No stepQuantum: single-core snapshot guest stepped by sbc_run budget.
 */
export class SbcEmuEngineAdapter implements EngineAdapter {
  private rngState = 0x9e3779b9;
  private legacySchedule: ((cb: () => void, delayCycles: number) => void) | null = null;

  constructor(private readonly owner: SbcEmuRunner) {}

  capabilities(): string[] {
    return ['gpio', 'i2c', 'spi', 'uart', 'persistence'];
  }

  drivePin(boardPin: string, high: boolean): void {
    try { (this.owner as any).engine.setGpioInput?.(String(boardPin), !!high); } catch { /* ignore */ }
  }

  readPin(boardPin: string): number | null {
    try {
      const s = (this.owner as any).engine.sampleGpioOut?.(String(boardPin));
      if (!s || !s.driving) return null;
      const rail = Number((this.owner as any).gpioRailV?.()) || 3.3;
      return (s.level ? 1 : 0) * rail;
    } catch { return null; }
  }

  nowCycles(): number {
    const o: any = this.owner as any;
    return (Number(o.simCycleCount) || 0) + (Number(o.schedCursor) || 0);
  }

  /** Extra (non-contract): cycles/µs scale, hidden behind nowUs(). */
  cyclesPerUs(): number {
    try { return Number((this.owner as any).cyclesPerMicrosecond()) || 16; } catch { return 16; }
  }

  nowUs(): number { return Math.floor(this.nowCycles() / this.cyclesPerUs()); }

  /** Extra (non-contract): backs legacy _boardTimeMs exactly. */
  nowMs(): number {
    try { return Number((this.owner as any).getSimulatedTimeMs()) || 0; } catch { return 0; }
  }

  schedule(delayCycles: number, cb: () => void): void {
    try {
      if (typeof cb !== 'function') return;
      const d = Math.max(0, Math.floor(Number(delayCycles) || 0));
      if (this.legacySchedule) { this.legacySchedule(cb, d); return; }
      const o: any = this.owner as any;
      o.schedQueue.push({ target: (Number(o.simCycleCount) || 0) + (Number(o.schedCursor) || 0) + d, cb });
    } catch { /* ignore */ }
  }

  /** Capture the base-installed scheduler once (step-counted queue owner). */
  attachLegacyScheduler(fn: unknown): void {
    if (!this.legacySchedule && typeof fn === 'function') {
      this.legacySchedule = fn as (cb: () => void, delayCycles: number) => void;
    }
  }

  // ── Determinism (plan §6F): seeded PRNG, fixed default ──
  setSeed(seed: number): void {
    const s = Number(seed) >>> 0;
    this.rngState = s || 0x9e3779b9;
  }

  rng(): number {
    let t = (this.rngState = (this.rngState + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

export class SbcEmuRunner extends ArmRunnerBase {
  protected uartTxPins = ['1', '3', 'TX', 'RX', 'GPIO1', 'GPIO3'];
  protected uartRxPins = ['3', '1', 'RX', 'TX', 'GPIO3', 'GPIO1'];
  protected engine = new SbcEmuEngine(this);
  /** Phase 2 EngineAdapter (see SbcEmuEngineAdapter; created via makeEngineAdapter so the Pi 3 subclass swaps in its own). */
  protected engineAdapter: SbcEmuEngineAdapter | null = null;

  constructor(
    hexData: string,
    componentsDef: any[],
    wiresDef: any[],
    onStateUpdate: (state: any) => void,
    options: AVRRunnerOptions & { boardType?: string } = {},
  ) {
    // Telemetry-only wrapper: the base runner's step-counted time drives its
    // pace governor; the HOST pace pill instead needs the guest's own clock.
    // Overwrite simTimeMs on the outgoing state message (never the runner's
    // internal clock) and attach MIPS. No pacing code is touched here.
    const self: { runner?: SbcEmuRunner } = {};
    super(hexData, componentsDef, wiresDef, (state: any) => {
      if (state && state.type === 'state' && self.runner) {
        try {
          const s = (self.runner.engine as SbcEmuEngine).stats;
          const guestMs = Number(s.simNs) / 1e6;
          if (Number.isFinite(guestMs) && guestMs >= 0) {
            state.simTimeMs = guestMs;
            state.perf = {
              ...(state.perf || {}),
              guestMs,
              ...(Number.isFinite(s.mips) ? { mips: s.mips } : {}),
            };
          }
        } catch { /* telemetry never breaks the state channel */ }
      }
      onStateUpdate(state);
    }, options);
    self.runner = this;
    // boardPinMap() caches on first call — never call it before the fallback
    // list is installed, or the GPIO poll loop would stay empty for this boot.
    if (this.boardPinList.length === 0) this.boardPinList = PIN_MAP.slice();
    (this as any).pinPollCache = null;
    this.installEngineAdapter();
    try { const s = Number((options as any)?.seed); if (Number.isFinite(s)) this.engineAdapter?.setSeed(s); } catch { /* ignore */ }
    void this.boot(String(options.boardType || 'openhw-rp4b'));
  }

  /** Phase 2 adapter factory (Pi 3 subclass overrides: no persistence). */
  protected makeEngineAdapter(): SbcEmuEngineAdapter {
    return new SbcEmuEngineAdapter(this);
  }

  /** Phase 2 determinism seam (plan §6F): seed the adapter PRNG. */
  setSeed(seed: number): void {
    try { (this.engineAdapter ??= this.makeEngineAdapter()).setSeed(seed); } catch { /* ignore */ }
  }

  /**
   * Phase 2: install the v1 ComponentContext and re-install the legacy
   * handles FROM the adapter (identical behavior; netOf lives on the
   * context in v1 — _boardNetOf/_boardPinOf/_boardPinFor stay base-installed).
   */
  private installEngineAdapter(): void {
    try {
      const adapter = (this.engineAdapter ??= this.makeEngineAdapter());
      for (const inst of this.instances.values()) {
        const a: any = inst as any;
        adapter.attachLegacyScheduler(a._scheduleBoardCycles);
        /** @deprecated legacy handle — installed from the adapter. */
        a._driveBoardPin = (boardPin: string, isHigh: boolean) => adapter.drivePin(boardPin, isHigh);
        /** @deprecated legacy handle — installed from the adapter. */
        a._scheduleBoardCycles = (cb: () => void, delayCycles: number) => adapter.schedule(delayCycles, cb);
        /** @deprecated legacy handle — installed from the adapter. */
        a._boardCyclesNow = () => adapter.nowCycles();
        /** @deprecated legacy handle — installed from the adapter. */
        a._boardCyclesPerUs = () => adapter.cyclesPerUs();
        /** @deprecated legacy handle — installed from the adapter. */
        a._boardTimeMs = () => adapter.nowMs();
        const ctx: ComponentContext = {
          engine: adapter,
          netOf: (pinId: string) => {
            try { return typeof a._boardPinOf === 'function' ? a._boardPinOf(pinId) : null; } catch { return null; }
          },
          peers: () => Array.from(this.instances.values()) as any,
          rng: () => adapter.rng(),
          setSeed: (seed: number) => adapter.setSeed(seed),
        };
        a._componentContext = ctx;
        a._engineAdapter = adapter;
      }
    } catch { /* adapter wiring never breaks boot */ }
  }

  protected gpioRailV(): number { return 3.3; }
  protected cyclesPerMicrosecond(): number { return 16; }
  protected budgetForDelta(deltaMs: number): number {
    return Math.min(STEP_BUDGET, Math.floor(Math.max(0, deltaMs) * 1000 * Math.max(0.05, Number(this.speed) || 1)));
  }
  protected maxBudgetPerTick(): number { return STEP_BUDGET; }
  protected tickIntervalMs(): number { return 12; }

  /** All wired host components reachable from this board (deduped by instance). */
  wiredBoardEndpoints(): Wired[] {
    const out = new Map<string, Wired>();
    for (const pin of this.boardPinMap()) {
      for (const ep of this.getProtocolEndpointsForPin(pin)) {
        const id = String(ep.inst?.id || '');
        if (!id) continue;
        const key = `${id}:${pin}`;
        if (out.has(key)) continue;
        out.set(key, { inst: ep.inst, pinId: String(ep.pinId), boardPin: String(pin) });
      }
    }
    return Array.from(out.values());
  }

  /** Current host-driven level on GPIO27, from the base runner's netlist solve. */
  buttonLevel27(): boolean | null {
    const st = this.pinStates['27'];
    return typeof st === 'boolean' ? st : null;
  }

  getRichTelemetrySnapshot(_options: any = {}): any {
    const s = (this.engine as SbcEmuEngine).stats;
    return { boardId: this.boardId, pins: { ...this.pinStates }, components: [], sbc: { ...s } };
  }
}
