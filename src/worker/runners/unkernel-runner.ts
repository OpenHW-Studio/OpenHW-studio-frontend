/**
 * unkernel-runner.ts — opt-in "unkernel" engine for the Pi board slots.
 *
 * This is a REAL Linux boot: the paravirtual kernel patch set from
 * `sperte/unkernel` commit d633e65 (Debian 13.7 aarch64 guest, 32-line
 * GPIO_V2 chardev plus I2C/SPI/PWM/ADC chardevs) runs in this worker through
 * the SDK's web entry. The guest runs unmodified CPython + python3-libgpiod
 * from a prepared data disk; a guest `gpiod` line write arrives at the
 * synchronous `wasm_driver_gpio_set` wasm import and this runner samples the
 * line level into the ordinary host component models (LED, relay, ...).
 *
 * HONEST BOUNDARY: unkernel is a generic aarch64 Linux profile placed in the
 * Pi 3 / Pi 4 / Pi 5 board slots by the Engine selector. It is NOT an
 * emulated BCM SoC: there is no device tree, VC4, RP1, RPi OS numbering or
 * real interrupt timing. Guest line N == board GPIO N on this synthetic
 * gpiochip; the other peripherals are paravirtual chardevs. See
 * `src/engines/unkernel/README.md` and `matrix.md`.
 *
 * Engine resolution: `importEngine('unkernel/web', <vendor URL>)` — the
 * single engine-resolution point. All bytes are repo-pinned under
 * public/vendor/board-engines/unkernel and public/wasm/unkernel.
 */
import { ArmRunnerBase, ArmEngineHooks, importEngine } from './arm-runner-base.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';
import { UNKERNEL_ASSETS } from '../../engines/unkernel/index.ts';

const RAM_MIB = 512;
/** Immutable, repo-pinned template bytes — reuse across boots in one worker. */
const TEMPLATE_CACHE = new Map<string, Promise<ArrayBuffer>>();
function cachedTemplate(url: string): Promise<ArrayBuffer> {
  let p = TEMPLATE_CACHE.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`data template: HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    p.catch(() => { if (TEMPLATE_CACHE.get(url) === p) TEMPLATE_CACHE.delete(url); });
    TEMPLATE_CACHE.set(url, p);
  }
  return p;
}
const LINE_ENCODER = new TextEncoder();
const LINE_DECODER = new TextDecoder();
/** Host telemetry capture only needs a few samples per second, not one per
 * 8 ms simulator tick. Guest line writes still publish synchronously. */
const TELEMETRY_REFRESH_MS = 80;

/** Guest Python used when the editor has no script. Real Debian gpiod, not a JS shim. */
const DEFAULT_SCRIPT = `import time
import gpiod
from gpiod.line import Direction, Value
open('/dev/console', 'w').write('UNKERNEL_PY_START\\n')
chip = gpiod.Chip('/dev/gpiochip0')
r = chip.request_lines({17: gpiod.LineSettings(direction=Direction.OUTPUT)}, consumer='openhw-unkernel')
r.set_value(17, Value.ACTIVE)
open('/dev/console', 'w').write('UNKERNEL_PY_HIGH\\n')
time.sleep(30)
`;

function pinNumber(pinId: string): number | null {
  const s = String(pinId || '').trim();
  const m = /^(?:GPIO|GP|BCM|D|A)?(\d+)$/i.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 0 && n <= 31 ? n : null;
}

function absolute(path: string): string {
  try { return new URL(path, (self as any).location?.href || location.href).href; }
  catch { return path; }
}

interface Edge { pin: number; high: boolean; cycle: number }

class UnkernelEngine implements ArmEngineHooks {
  private vm: any = null;
  private tx: number[] = [];
  /** Guest gpiochip line levels, keyed by BCM line number. */
  private outputs = new Map<number, number>();
  private driven = new Set<number>();
  private inputs = new Map<number, number>();
  private edges: Edge[] = [];
  private bootMs = 0;
  private stage = 'idle';
  private logLines: string[] = [];
  /** Console chunks can split a line; buffer until '\n' before filtering. */
  private consolePending = '';
  private owner: UnkernelRunner;

  constructor(owner: UnkernelRunner) { this.owner = owner; }

  stats() {
    return { stage: this.stage, bootMs: this.bootMs, driven: [...this.driven], lines: Object.fromEntries(this.outputs), lastLog: this.logLines.slice(-12) };
  }

  private say(text: string): void {
    const line = String(text).replace(/\r?\n+$/, '');
    this.logLines.push(line);
    if (this.logLines.length > 64) this.logLines.shift();
    const bytes = LINE_ENCODER.encode(line + '\r\n');
    for (const b of bytes) this.tx.push(b);
  }

  async loadFirmware(firmware: string, boardType: string): Promise<void> {
    const started = performance.now();
    try {
      this.stage = 'import';
      const sdk = await importEngine('unkernel/web', absolute(UNKERNEL_ASSETS.sdk));
      if (!sdk?.createKernel) throw new Error('unkernel/web SDK has no createKernel export');
      const support = await sdk.checkSupport?.();
      if (support && support.ok === false) {
        throw new Error(`unsupported browser: ${(support.problems || []).join('; ') || 'no JSPI'}`);
      }
      this.stage = 'assets';
      // The distro is read lazily with Range requests by the SDK; only the
      // data template is fetched here, and its pinned bytes are cached for
      // later boots in the same worker.
      const [template] = await Promise.all([
        cachedTemplate(absolute(UNKERNEL_ASSETS.dataTemplate)),
      ]);
      this.stage = 'boot';
      const self = this;
      const vm = await sdk.createKernel({
        kernel: absolute(UNKERNEL_ASSETS.kernel),
        distro: absolute(UNKERNEL_ASSETS.distro),
        disks: [{ kind: 'data', template: new Uint8Array(template), mode: 'snapshot' }],
        memoryMiB: RAM_MIB,
        vsock: true,
        gpio: {
          set(line: number, value: number): number {
            const n = Number(line) | 0;
            if (n < 0 || n > 31) return -22;
            const level = value ? 1 : 0;
            self.outputs.set(n, level);
            self.driven.add(n);
            // Apply synchronously, like the Node spike: the wasm import is
            // the guest's write, so the host model sees it at that instant.
            // (The edge ring is kept for the base runner's generic poll.)
            try { self.owner.applyGuestGpio(n, level); } catch { /* ignore */ }
            try { self.edges.push({ pin: n, high: !!level, cycle: self.owner.cycleStamp() }); } catch { /* ignore */ }
            return 0;
          },
          get(line: number): number { return self.inputs.get(Number(line) | 0) || 0; },
        },
        onOutput: (bytes: Uint8Array | Uint8Array[]) => {
          // The guest's hvc0 console is the real proof, but its kernel ring
          // (thousands of "[ 0.000] ..." lines) would push the Debian
          // banner and the guest script markers past the UI's 4 KiB serial
          // window. Drop only those kernel-timestamp lines; every other
          // guest line (welcome, shell prompts, script writes) is passed
          // through verbatim.
          const chunks = Array.isArray(bytes) ? bytes : [bytes];
          for (const chunk of chunks) {
            this.consolePending += LINE_DECODER.decode(chunk);
            let nl: number;
            while ((nl = this.consolePending.indexOf('\n')) >= 0) {
              const line = this.consolePending.slice(0, nl + 1);
              this.consolePending = this.consolePending.slice(nl + 1);
              if (/^\[\s*\d+\.\d+\]/.test(line)) continue;
              for (const b of LINE_ENCODER.encode(line)) this.tx.push(b & 0xff);
            }
          }
        },
        log: (msg: string) => {
          const line = String(msg || '');
          if (/kw-overlay: SAFE MODE|DATA DISK|BootError|panic:/i.test(line)) this.say(`[unkernel host] ${line.slice(0, 300)}`);
        },
      });
      this.vm = vm;
      this.bootMs = Math.round(performance.now() - started);
      this.stage = 'ready';
      this.say(`[unkernel] Debian aarch64 booted in ${this.bootMs} ms (board slot ${boardType || 'pi'})`);
      this.say('[unkernel] real Linux guest: CPython 3.13 + python3-libgpiod on /dev/gpiochip0 (32 lines)');

      const script = String((this.owner as any).script || '').trim() || DEFAULT_SCRIPT;
      this.say('[unkernel] guest python script started');
      // Run the user's editor code verbatim inside the guest. Do NOT pretend
      // Pyodide shims exist here: the script must use Debian APIs (gpiod).
      void (async () => {
        try {
          const b64 = btoa(unescape(encodeURIComponent(script.endsWith('\n') ? script : script + '\n')));
          const w = await vm.exec('sh', ['-c', `echo ${b64} | base64 -d > /tmp/openhw_guest.py`], { user: 'root', timeout: 60000 });
          if (w.exitCode !== 0) throw new Error(`write script: exit ${w.exitCode}: ${w.stderr}`);
          const r = await vm.exec('python3', ['/tmp/openhw_guest.py'], { user: 'root', timeout: 300000 });
          if (r.stdout) this.say(`[unkernel] stdout: ${String(r.stdout).trim().slice(0, 1000)}`);
          if (r.stderr) this.say(`[unkernel] stderr: ${String(r.stderr).trim().slice(0, 1000)}`);
          this.say(`[unkernel] guest python exited (${r.exitCode})`);
        } catch (e) {
          this.say(`[unkernel] guest python failed: ${String(e).slice(0, 500)}`);
        }
      })();
    } catch (err) {
      this.stage = 'error';
      this.say(`[unkernel] BOOT FAILED: ${String((err as any)?.message || err).slice(0, 600)}`);
      // Never silently fall back to Pyodide: an unkernel selection that
      // cannot boot says so on the serial monitor and stays idle.
      throw err;
    }
  }

  stepBudget(_budget: number): number { return 0; }
  tickEnd(): void {
    // Keep host pin telemetry fresh for lines the guest still holds: the UI
    // enables telemetry a couple of seconds after Run, and our synchronous
    // publish happened earlier. Re-asserting the level (without re-driving
    // voltages) lets BaseComponent capture the logic level in its ring.
    // Re-asserting 125 times/s was pure churn; 80 ms still gives the UI
    // several samples per second, and guest writes publish synchronously.
    if (!this.outputs.size) return;
    const now = performance.now();
    if (now - this.lastTelemetryRefresh < TELEMETRY_REFRESH_MS) return;
    this.lastTelemetryRefresh = now;
    this.owner.refreshGuestGpioTelemetry();
  }
  private lastTelemetryRefresh = 0;
  isHalted(): boolean { return false; }
  drainUartOut(): number[] { return this.tx.splice(0, this.tx.length); }
  injectUartByte(value: number): void {
    try { this.vm?.write(String.fromCharCode(value & 0xff)); } catch { /* ignore */ }
  }
  sampleGpioOut(pinId: string): { level: number; driving: boolean } | null {
    const n = pinNumber(pinId);
    if (n === null || !this.driven.has(n)) return null;
    // Keep the base runner's INPUT pump alive (it uses this as a peeker),
    // but never let its OUTPUT half re-publish the line: the generic pump
    // also calls dispatchOptionalProtocols(), which sends a dutyCycle=0
    // onPWM event to LEDs and turns them straight back off. Guest outputs
    // are published synchronously by UnkernelRunner.applyGuestGpio instead.
    return { level: this.outputs.get(n) || 0, driving: false };
  }
  setGpioInput(pinId: string, high: boolean): void {
    const n = pinNumber(pinId);
    if (n !== null) this.inputs.set(n, high ? 1 : 0);
  }
  popGpioEdges(): Edge[] { return this.edges.splice(0, this.edges.length); }
  close(): void {
    try { this.vm?.write('\npoweroff\n'); } catch { /* ignore */ }
    try { this.vm?.stop?.(); } catch { /* ignore */ }
    this.vm = null;
  }
}

export class UnkernelRunner extends ArmRunnerBase {
  protected engine = new UnkernelEngine(this);
  protected readonly script: string;
  constructor(
    hexData: string,
    componentsDef: any[],
    wiresDef: any[],
    onStateUpdate: (state: any) => void,
    options: AVRRunnerOptions & { boardType?: string; pyScript?: string } = {},
  ) {
    const self: { runner?: UnkernelRunner } = {};
    super(hexData, componentsDef, wiresDef, (state: any) => {
      if (state && state.type === 'state' && self.runner) {
        try { (state as any).perf = { ...(state as any).perf, ...(self.runner.engine.stats() as any) }; } catch { /* telemetry never breaks state */ }
      }
      onStateUpdate(state);
    }, options);
    self.runner = this;
    this.script = String(options.pyScript || '');
    // boardPinMap() caches on first call; use the canonical 40-pin Pi order
    // so GPIO numbers map to host pins before the first GPIO poll.
    const PI_PIN_MAP = ['3V3', '5V', '2', '5V', '3', 'GND', '4', '14', 'GND', '15', '17', '18', '27', 'GND', '22', '23', '3V3', '24', '10', 'GND', '9', '25', '11', '8', 'GND', '7', '0', '1', 'GND', '12', 'GND.1', '16', '20', 'GND.2', '21', '26', 'GND.3', 'GND.4', '19', '13', '6'];
    if (this.boardPinList.length === 0) this.boardPinList = PI_PIN_MAP;
    (this as any).pinPollCache = null;
    void this.boot(String(options.boardType || 'openhw-rp4a'));
  }

  /** Board pin label → BCM line number (base runner's edge-label map). */
  gpioIndex(pinId: string): number { return pinNumber(pinId) ?? -1; }

  /** Monotonic step counter (the base advances it once per 12 ms tick). */
  cycleStamp(): number { return Number((this as any).simCycleCount) || 0; }

  /** Re-announce held guest lines so telemetry capture sees their level. */
  refreshGuestGpioTelemetry(): void {
    for (const [line, level] of (this.engine as any).outputs as Map<number, number>) {
      const pinId = this.gpioEdgeLabel(line);
      if (!pinId) continue;
      for (const ep of this.getProtocolEndpointsForPin(pinId)) {
        try { ep.inst.onPinStateChange(ep.pinId, !!level, this.simCycleCount); } catch { /* ignore */ }
      }
    }
  }

  /** Publish one guest gpiochip line into the wired component models now. */
  applyGuestGpio(line: number, level: number): void {
    const pinId = this.gpioEdgeLabel(line);
    if (!pinId) return;
    this.publishGpio(pinId, !!level);
    // LEDLogic and friends compute illuminated/duty in update(), not on the
    // voltage setter; advance the affected models in this same wasm import
    // so host telemetry never lags a short-lived guest line assertion.
    for (const ep of this.getProtocolEndpointsForPin(pinId)) {
      try { ep.inst.update(this.simCycleCount, this.currentWires, this.instances as any); } catch { /* ignore */ }
    }
  }

  protected gpioRailV(): number { return 3.3; }
  protected cyclesPerMicrosecond(): number { return 16; }
  protected budgetForDelta(_deltaMs: number): number { return 0; }
  protected maxBudgetPerTick(): number { return 0; }
  protected tickIntervalMs(): number { return 12; }
}
