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

const WASM_URL = '/vendor/board-engines/sbc-emu/sbc-emu.wasm';
const SNAPSHOT_URL = '/wasm/sbc-emu/rp4b-periph.snap';
/** A 32 MiB FAT image with a marker file, served from the repo-pinned mirror. */
const DISK_URL = '/wasm/sbc-emu/rp4b-sd.img';
const RAM_MB = 512;
const STEP_BUDGET = 2_000_000;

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
  private ledAttached = false;
  private buttonInst: any = null;
  private buttonPinId = '';
  private sensorInst: any = null;
  private analogInst: any | null = null;
  private analogBoardPin = '';
  private lastLed = -1;
  private lastStats = 0;
  private lastInsns = 0;
  private jitSlots: number[] = [];
  private jitFree: number[] = [];
  stats = { insns: 0, simNs: 0, wallMs: 0, ready: false, bootMs: 0 };

  constructor(private readonly owner: SbcEmuRunner) {}

  /** Bytes of the pinned SD image; guest writes stay in sbc-emu's overlay. */
  private disk: Uint8Array = new Uint8Array(0);

  async loadFirmware(_firmware: string, _boardType: string): Promise<void> {
    this.t0 = performance.now();
    const [wasm, snapshot, disk] = await Promise.all([
      fetch(WASM_URL).then((r) => { if (!r.ok) throw new Error(`sbc-emu.wasm: ${r.status}`); return r.arrayBuffer(); }),
      fetch(SNAPSHOT_URL).then((r) => { if (!r.ok) throw new Error(`rp4b snapshot: ${r.status}`); return r.arrayBuffer(); }),
      fetch(DISK_URL).then((r) => { if (!r.ok) throw new Error(`rp4b SD image: ${r.status}`); return r.arrayBuffer(); }),
    ]);
    this.disk = new Uint8Array(disk);
    const env = {
      // Serve the pinned image; sbc-emu applies guest-written sectors from its
      // own in-memory overlay (no host write callback exists in the C ABI).
      sbc_disk_read: (lba: number, count: number, ptr: number) => {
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
    };
    const { instance } = await WebAssembly.instantiate(wasm, { env });
    this.ex = instance.exports;
    // The snapshot was taken with one core and no Bluetooth; sbc_restore builds
    // the same machine (local network, no card) when smp() is 1.
    this.ex.sbc_smp(1);
    const bytes = new Uint8Array(snapshot);
    const ptr = this.ex.sbc_alloc(bytes.length) >>> 0;
    new Uint8Array(this.ex.memory.buffer).set(bytes, ptr);
    const sectors = Math.floor(this.disk.length / 512);
    if (this.ex.sbc_restore(RAM_MB, sectors, ptr, bytes.length) !== 0) {
      throw new Error('sbc-emu: Pi 4 B snapshot restore failed');
    }
    this.ex.sbc_jit(1);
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
    const endpoints = this.owner.wiredBoardEndpoints();
    this.ledAttached = endpoints.some((e) => pinNumber(e.boardPin) === 17 && /led|lamp/i.test(String(e.inst?.type || '')));
    const button = endpoints.find((e) => pinNumber(e.boardPin) === 27
      && /button|switch|keypad/i.test(String(e.inst?.type || '')));
    this.buttonInst = button?.inst || null;
    this.buttonPinId = button?.pinId || '';
    this.sensorInst = endpoints.find((e) => /bme|bmp|dht|sensor/i.test(String(e.inst?.type || '')))?.inst || null;
    const analog = endpoints.find((e) => typeof e.inst?.getPinVoltage === 'function'
      && /potentiometer|joystick|ldr|thermistor|sensor/i.test(String(e.inst?.type || '')));
    this.analogInst = analog?.inst || null;
    this.analogBoardPin = analog?.boardPin || '';
  }

  /** Push host model values into the emulated SoC. No-op unless a model is wired. */
  private pumpHostHooks(): void {
    if (!this.ex) return;
    if (this.buttonInst) {
      // Button models publish `pressed` in state (they do not source a pin
      // voltage), so read the model directly. `sbc_gpio_input(-1)` releases
      // the line and lets the BCM2711 pull decide when it is not pressed.
      const s = this.buttonInst.state || {};
      const pressed = !!(s.pressed ?? s.value ?? false);
      this.ex.sbc_gpio_input(27, pressed ? 1 : -1);
    }
    if (this.sensorInst) {
      const temp = sensorField(this.sensorInst, ['temperature', 'temp', 'temperatureC', 'temperature_c']);
      const pressure = sensorField(this.sensorInst, ['pressure', 'pressurePa', 'pressure_hpa']);
      const humidity = sensorField(this.sensorInst, ['humidity', 'humidityRH', 'humidity_rh']);
      if (temp !== null) this.ex.sbc_set_sensor(0, temp);
      // BMP180-family models publish pascals; BME280's IIO input is hPa.
      if (pressure !== null) this.ex.sbc_set_sensor(1, pressure > 5000 ? pressure / 100 : pressure);
      if (humidity !== null) this.ex.sbc_set_sensor(2, humidity);
    }
    if (this.analogInst && this.analogBoardPin) {
      const ch = pinNumber(this.analogBoardPin);
      if (ch !== null && ch < 8) {
        let volts = NaN;
        for (const p of ['SIG', 'A0', 'p2', '2', 'WIPER', 'HORZ', 'VERT']) {
          try { const v = Number(this.analogInst.getPinVoltage(p)); if (Number.isFinite(v) && v > 0) { volts = v; break; } } catch { /* next */ }
        }
        if (Number.isFinite(volts)) this.ex.sbc_set_adc(ch, Math.min(3.3, Math.max(0, volts)));
      }
    }
  }

  stepBudget(budget: number): number {
    const ex = this.ex;
    if (!ex) return 0;
    // Guest RX: the UI's SERIAL_INPUT is typed into the emulated UART.
    while (this.rx.length && ex.sbc_uart_room()) ex.sbc_uart_in(this.rx.shift()!);
    const before = ex.sbc_insns();
    ex.sbc_run(Math.min(budget, STEP_BUDGET), (performance.now() - this.t0) * 1e6);
    this.pumpHostHooks();
    const n = ex.sbc_uart_take();
    if (n) {
      const p = ex.sbc_uart_ptr() >>> 0;
      const text = new TextDecoder().decode(this.mem().slice(p, p + n));
      for (const ch of text) this.tx.push(ch.charCodeAt(0) & 0xff);
    }
    const insns = ex.sbc_insns();
    this.stats.insns = insns;
    this.stats.simNs = ex.sbc_now_ns();
    const wall = performance.now() - this.t0;
    this.stats.wallMs = wall;
    // Host telemetry, clearly labelled: guest bytes never contain this prefix.
    if (wall - this.lastStats >= 2000) {
      const mips = (insns - this.lastInsns) / ((wall - this.lastStats) * 1e3);
      this.tx.push(...new TextEncoder().encode(`[SBCSTAT insns=${insns} simNs=${Math.round(this.stats.simNs)} mips=${mips.toFixed(2)}]\r\n`));
      this.lastInsns = insns; this.lastStats = wall;
    }
    return Math.max(1, Math.floor(insns - before));
  }

  drainUartOut(): number[] { return this.tx.splice(0, this.tx.length); }
  injectUartByte(value: number): void { if (this.rx.length < 4096) this.rx.push(value & 0xff); }
  isHalted(): boolean { return false; }

  sampleGpioOut(pinId: string): { level: number; driving: boolean } | null {
    if (!this.ledAttached || pinNumber(pinId) !== 17 || !this.ex) return null;
    const level = this.ex.sbc_gpio_level(17) ? 1 : 0;
    if (level === this.lastLed) return { level, driving: true };
    this.lastLed = level;
    return { level, driving: true };
  }

  setGpioInput(pinId: string, high: boolean): void {
    if (!this.buttonInst || pinNumber(pinId) !== 27 || !this.ex) return;
    this.ex.sbc_gpio_input(27, high ? 1 : 0);
  }

  close(): void { this.running = false; }
  private running = true;
}

export class SbcEmuRunner extends ArmRunnerBase {
  protected uartTxPins = ['1', '3', 'TX', 'RX', 'GPIO1', 'GPIO3'];
  protected uartRxPins = ['3', '1', 'RX', 'TX', 'GPIO3', 'GPIO1'];
  protected engine = new SbcEmuEngine(this);

  constructor(
    hexData: string,
    componentsDef: any[],
    wiresDef: any[],
    onStateUpdate: (state: any) => void,
    options: AVRRunnerOptions & { boardType?: string } = {},
  ) {
    super(hexData, componentsDef, wiresDef, onStateUpdate, options);
    if (this.boardPinMap().length === 0) this.boardPinList = PIN_MAP.slice();
    void this.boot(String(options.boardType || 'openhw-rp4b'));
  }

  protected gpioRailV(): number { return 3.3; }
  protected cyclesPerMicrosecond(): number { return 16; }
  protected budgetForDelta(deltaMs: number): number {
    return Math.min(STEP_BUDGET, Math.floor(Math.max(0, deltaMs) * 1000 * Math.max(0.05, Number(this.speed) || 1)));
  }
  protected maxBudgetPerTick(): number { return STEP_BUDGET; }
  protected tickIntervalMs(): number { return 8; }

  /** All wired host components reachable from this board (deduped by instance). */
  wiredBoardEndpoints(): Wired[] {
    const out = new Map<string, Wired>();
    for (const pin of this.boardPinMap()) {
      for (const ep of this.getProtocolEndpointsForPin(pin)) {
        const id = String(ep.inst?.id || '');
        if (!id || out.has(id)) continue;
        out.set(id, { inst: ep.inst, pinId: String(ep.pinId), boardPin: String(pin) });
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
