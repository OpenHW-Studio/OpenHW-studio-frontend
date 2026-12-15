import { ArmRunnerBase, importEngine } from "/src/worker/runners/arm-runner-base.ts";
import { GatewayLink, GATEWAY_DEFAULT_URL, resolveGatewayUrl } from "/src/worker/net/gateway-link.ts";
import {
  collectI2CSlaveAddresses,
  createI2CBridge,
  createSPIBridge,
  levelPassiveNets
} from "/src/worker/bus-bridge.ts";
const F4_UART_TX = ["PA9", "A9", "TX", "TX0", "TX1"];
const F4_UART_RX = ["PA10", "A10", "RX", "RX0", "RX1"];
const F4_UART2_TX = ["PA2", "A2", "TX2"];
const F4_UART2_RX = ["PA3", "A3", "RX2"];
function f4SerialUsart(chip) {
  return String(chip || "").toLowerCase() === "stm32f407" ? 2 : 1;
}
function f4LedFor(chip) {
  const c = String(chip || "").toLowerCase();
  if (c.includes("429")) return { bank: "G", pin: 13 };
  if (c.includes("407ve") || c.includes("407ze")) return { bank: "A", pin: 6 };
  if (c.includes("401") || c.includes("411")) return { bank: "C", pin: 13 };
  return { bank: "D", pin: 12 };
}
function f4ChipForType(boardType) {
  const t = String(boardType || "").toLowerCase();
  if (t.includes("429")) return "stm32f429";
  if (t.includes("407ve") || t.includes("407ze") || t.includes("f407ve")) return "stm32f407ve";
  if (t.includes("401")) return "stm32f401";
  if (t.includes("411")) return "stm32f411";
  if (t.includes("407")) return "stm32f407";
  return "stm32f407";
}
function f4SvdFor(chip) {
  const c = String(chip || "").toLowerCase();
  if (c.includes("401")) return "stm32f401.svd";
  if (c.includes("411")) return "stm32f411.svd";
  if (c.includes("429")) return "stm32f429.svd";
  return "stm32f407.svd";
}
function f4DcmiPattern() {
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = 16 + i;
  return out;
}
function f4QspiImage() {
  const W = 32, H = 16;
  const out = new Uint8Array(W * H * 2);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = ((x & 31) << 11 | (y * 4 & 63) << 5 | x + y & 31) & 65535;
      out[(y * W + x) * 2] = v & 255;
      out[(y * W + x) * 2 + 1] = v >> 8 & 255;
    }
  }
  return out;
}
function f4Rgb565ToPacked(lo, hi) {
  const v = (lo & 255 | (hi & 255) << 8) & 65535;
  const r5 = v >> 11 & 31, g6 = v >> 5 & 63, b5 = v & 31;
  return ((r5 << 3 | r5 >> 2) << 16 | (g6 << 2 | g6 >> 4) << 8 | (b5 << 3 | b5 >> 2)) >>> 0;
}
function b64ToU8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export class Stm32f4Runner extends ArmRunnerBase {
  constructor(hexData, componentsDef, wiresDef, onStateUpdate, options = {}) {
    super(hexData, componentsDef, wiresDef, onStateUpdate, options);
    // UART pin candidates depend on the board's Serial USART: Disco F407
    // wires PA2/PA3 (USART2) as the monitor pair, all other F4 boards use
    // PA9/PA10 (USART1). Set per instance in the constructor below.
    this.uartTxPins = F4_UART_TX;
    this.uartRxPins = F4_UART_RX;
    this.engine = this.makeEngine();
    this.mcu = null;
    this.chip = "stm32f407";
    // Unified-gateway Ethernet state (F407/F429): TX frames tapped at
    // create-time onTx queue here; RX frames from the link queue for
    // per-drain ethInject. Teardown rides close().
    this.netSessionId = "";
    this.netGatewayUrl = "";
    this.netLink = null;
    this.netTx = [];
    this.netRx = [];
    this.netIp = "";
    this.netUp = false;
    this.netLastPublished = "";
    this.compAttrById = /* @__PURE__ */ new Map();
    /** F4 delta contract: the facade reports CUMULATIVE instCount (zeroed
     *  only on reset), so every execute() return must be differenced before
     *  it reaches the base simCycleCount — otherwise the pace pill climbs
     *  without bound. Same discipline as F1 retiredDelta. */
    this.f4LastAbs = -1;
    // PWM edge measurement for PWMProtocol-class consumers (servo, buzzer,
    // speaker, tb6612): the base dispatchOptionalProtocols funnel calls
    // onPWM(pin, {boardPin, isHigh}) with NO freq/duty/pulseUs, which
    // PWMProtocol can never settle on (proven live: servo/buzzer/speaker
    // pinToggles advance while pwmFrequencyHz/pulseUs stay 0). Measure
    // real edges here instead: hook stamps are simCycleCount-domain, and
    // slice quantization is absorbed by averaging the last 8 periods
    // before feeding settled meta (the protocol's own 4-sample stability
    // window then sees <5% jitter on a steady signal). Timer-AF outputs
    // (analogWrite) produce no GPIO change hooks at all — those pins are
    // served by the TIM3 tap extension (f4FeedTapPwm) when they land on
    // TIM3_CH1 (PA6), the one timer the engine tap reports.
    this.f4PwmEdges = /* @__PURE__ */ new Map();
    // Closed-loop pace state (runner-local; the shared base governor in
    // arm-runner-base.ts only brakes when virtual time LEADS wall by >120ms,
    // it never adds budget when the engine falls behind). Anchors are
    // rebased on boot/compile stalls exactly like the base governor.
    this.paceWallAnchor = 0;
    this.paceSimAnchor = 0;
    const optChip = String(options?.chip || "");
    const typeStr = String(options?.boardType || "");
    this.chip = (/^[a-z0-9_+-]+$/i.test(optChip) && optChip ? optChip : f4ChipForType(typeStr)).toLowerCase();
    if (f4SerialUsart(this.chip) === 2) {
      this.uartTxPins = [...F4_UART2_TX, ...F4_UART_TX];
      this.uartRxPins = [...F4_UART2_RX, ...F4_UART_RX];
    }
    try {
      this.snapshotCompAttrs(componentsDef);
    } catch {
    }
    try {
      this.netSessionId = String(options?.sessionId || "").trim();
    } catch {
      this.netSessionId = "";
    }
    try {
      this.netGatewayUrl = String(options?.gatewayUrl || "").trim();
    } catch {
      this.netGatewayUrl = "";
    }
    void this.boot("openhw-stm32f4");
  }
  /** Generic slave address of one instance (same chain as the collector). */
  busAddrOf(inst) {
    try {
      const id = String(inst?.id || "");
      const attrs = this.compAttrById.get(id) || {};
      const cands = [
        inst?.i2cAddr,
        typeof inst?.getI2CAddress === "function" ? inst.getI2CAddress() : NaN,
        attrs?.address,
        attrs?.i2cAddress,
        attrs?.addr
      ];
      for (const c of cands) {
        const v = Number(c);
        if (Number.isFinite(v)) return v & 127;
      }
    } catch {
    }
    return -1;
  }
  /** Snapshot component attrs for generic bus address resolution. */
  snapshotCompAttrs(componentsDef) {
    try {
      const defs = Array.isArray(componentsDef) ? componentsDef : [];
      this.compAttrById = /* @__PURE__ */ new Map();
      for (const c of defs) {
        if (c && c.id !== void 0) this.compAttrById.set(String(c.id), c.attrs || {});
      }
    } catch {
    }
  }
  /** Build F4 I2C/SPI device specs into withAssets (called pre-create). */
  buildBusSpecs(withAssets) {
    const bridgeCtx = {
      boardId: this.boardId,
      onStateUpdate: (msg) => {
        try {
          this.onStateUpdate(msg);
        } catch {
        }
      },
      getSimTimeMs: () => {
        try {
          return this.getSimulatedTimeMs();
        } catch {
          return 0;
        }
      },
      instances: this.instances,
      compAttrById: this.compAttrById,
      pinToNet: this.pinToNet,
      boardPinLevel: (pin) => {
        try {
          const v = this.pinStates?.[pin];
          return typeof v === "boolean" ? v : null;
        } catch {
          return null;
        }
      }
    };
    const addrs = collectI2CSlaveAddresses(bridgeCtx);
    if (addrs.length > 0) {
      const br = createI2CBridge(bridgeCtx);
      let rtcAddrs = /* @__PURE__ */ new Set();
      try {
        for (const inst of this.instances.values()) {
          const t = String(inst?.type || "").toLowerCase();
          if ((t === "openhw-ds1307-rtc" || t === "wokwi-ds1307-rtc") && (typeof inst?.onI2CStart === "function" || typeof inst?.onI2CWriteRegister === "function")) {
            const v = this.busAddrOf(inst);
            if (v >= 0) rtcAddrs.add(v & 127);
          }
        }
      } catch {
      }
      let ftAddrs = /* @__PURE__ */ new Set();
      try {
        for (const inst of this.instances.values()) {
          const t = String(inst?.type || "").toLowerCase();
          if (t === "openhw-ili9341-touch" && typeof inst?.ft5336Register === "function") {
            const v = this.busAddrOf(inst);
            if (v >= 0) ftAddrs.add(v & 127);
          }
        }
      } catch {
      }
      let curOwner = -1;
      withAssets.i2c = addrs.slice(0, 8).filter((a) => !rtcAddrs.has(a & 127) && !ftAddrs.has(a & 127)).map((a) => ({
        peripheral: "I2C1",
        address: a,
        // Claim read-mode on EVERY start: the facade fires onStart
        // for write and repeated-start-read alike (parseI2c passes
        // false always), and I2CProtocol only drains the pointer
        // write + fills its read queue when claimed with read=true.
        // Claiming false starved every bridge-served read (queue
        // never filled -> 0xFF; F4 sweep i2c1: BMP_ID:FF, ADXL:0).
        // On a plain write START the pending buffer is empty and
        // the stop-commit path is unchanged.
        // Facade now passes the matched address: only the owning
        // spec claims (other specs' starts would clobber the
        // bridge's active slave with the wrong model). Claim
        // mode by pending state: a repeated START with pointer
        // bytes buffered is a read (drain+fill); a fresh START
        // is a write (pointer bytes must land as register-select
        // for custom models like ADXL345 whose expectingRegister
        // resets on read-claims). Marker re-claims read-mode.
        onStart: (addr) => {
          if (addr && addr !== a) return;
          curOwner = a;
          try {
            this.f4I2cBusy = true;
          } catch {
          }
          try {
            br.start(a, br.pendingBytes() > 0);
          } catch {
          }
        },
        onWrite: (b) => {
          if (curOwner !== a) return;
          try {
            br.write(Number(b) & 255);
          } catch {
          }
        },
        // One marker per read transaction (facade push_rx FIFO):
        // return the model's whole queued chunk, not one byte.
        // Non-owning specs stay silent (marker addr demux).
        onRead: (addr) => {
          if (addr && addr !== a) return [];
          try {
            br.start(a, true);
          } catch {
          }
          try {
            return br.readChunk(32);
          } catch {
            return [255];
          }
        },
        onStop: () => {
          if (curOwner !== a) return;
          curOwner = -1;
          try {
            this.f4I2cBusy = false;
          } catch {
          }
          try {
            br.stop();
          } catch {
          }
        }
      }));
      try {
        this.f4I2cFine = withAssets.i2c.length > 0;
      } catch {
      }
      try {
        const oled = addrs.filter((a) => {
          for (const inst of this.instances.values()) {
            const t = String(inst?.type || "").toLowerCase();
            if ((t.includes("ssd1306") || t.includes("oled")) && this.busAddrOf(inst) === a) return true;
          }
          return false;
        });
        const sinks = addrs.filter((a) => !oled.includes(a));
        const ext = withAssets.ext_devices && typeof withAssets.ext_devices === "object" ? withAssets.ext_devices : {};
        if (oled.length > 0) {
          ext.oled = { i2c: "I2C1", addr: oled[0] };
        }
        if (sinks.length > 0) {
          ext.regfile = sinks.slice(0, 8).map((address) => ({
            peripheral: "I2C1",
            address,
            size: 256,
            init: []
          }));
        }
        withAssets.ext_devices = ext;
      } catch {
      }
    }
    let hasSpi = false;
    try {
      for (const inst of this.instances.values()) {
        if (typeof inst?.onSPIByte === "function" || typeof inst?.onSPIByteExchange === "function") {
          hasSpi = true;
          break;
        }
      }
    } catch {
    }
    try {
      for (const inst of this.instances.values()) {
        const t = String(inst?.type || "").toLowerCase();
        if (t !== "openhw-sd-card" && !t.includes("sd_card") && !t.includes("-sd")) continue;
        let sdCs = null;
        try {
          const pins = [];
          try {
            const p = inst?.pins;
            if (p && typeof p === "object") pins.push(...Object.keys(p));
          } catch {
          }
          const cands = pins.filter((p) => /^(CS|CSN|NSS|SS|STE)$/i.test(String(p || "").trim()));
          for (const cp of [...cands, "CS"]) {
            try {
              const net = this.pinToNet?.get?.(`${inst?.id}:${cp}`);
              if (net === void 0) continue;
              for (const [node, netId] of this.pinToNet) {
                if (netId !== net) continue;
                const sep = node.indexOf(":");
                if (sep < 0) continue;
                if (node.slice(0, sep) !== this.boardId) continue;
                sdCs = node.slice(sep + 1).toUpperCase();
                break;
              }
            } catch {
            }
            if (sdCs) break;
          }
        } catch {
        }
        const ext = withAssets.ext_devices && typeof withAssets.ext_devices === "object" ? withAssets.ext_devices : {};
        let hasRfPeer = false;
        try {
          for (const peer of this.instances.values()) {
            const pt = String(peer?.type || "").toLowerCase();
            if (pt === "openhw-nrf24l01" || pt === "openhw-mfrc522" || pt === "wokwi-mfrc522") {
              hasRfPeer = true;
              break;
            }
          }
        } catch {
        }
        if (!ext.spi_sd) ext.spi_sd = [{ peripheral: "SPI1", blocks: 8192, cs: hasRfPeer && sdCs ? sdCs : null }];
        try {
          const img = this.sdImageBytes;
          if (img && img.length > 0 && ext.spi_sd[0]) {
            ext.spi_sd[0].data = img;
          }
        } catch {
        }
        withAssets.ext_devices = ext;
        this.sdModelWanted = true;
        break;
      }
    } catch {
    }
    let rfCsPins = /* @__PURE__ */ new Set();
    try {
      const rfInitMfrc = new Array(128).fill(0);
      rfInitMfrc[55] = 146;
      const rfInitNrf = [8, 63, 3, 3, 3, 2, 14, 14];
      for (const inst of this.instances.values()) {
        const t = String(inst?.type || "").toLowerCase();
        const isNrf = t === "openhw-nrf24l01";
        const isMfrc = t === "openhw-mfrc522" || t === "wokwi-mfrc522";
        if (!isNrf && !isMfrc) continue;
        let rfCs = null;
        try {
          const pins = [];
          try {
            const p = inst?.pins;
            if (p && typeof p === "object") pins.push(...Object.keys(p));
          } catch {
          }
          const cands = pins.filter((p) => isMfrc ? /^(SDA|CS|CSN|NSS|SS|STE)$/i.test(String(p || "").trim()) : /^(CSN|CS|NSS|SS|STE)$/i.test(String(p || "").trim()));
          for (const cp of [...cands, isMfrc ? "SDA" : "CSN"]) {
            try {
              const net = this.pinToNet?.get?.(`${inst?.id}:${cp}`);
              if (net === void 0) continue;
              for (const [node, netId] of this.pinToNet) {
                if (netId !== net) continue;
                const sep = node.indexOf(":");
                if (sep < 0) continue;
                if (node.slice(0, sep) !== this.boardId) continue;
                rfCs = node.slice(sep + 1).toUpperCase();
                break;
              }
            } catch {
            }
            if (rfCs) break;
          }
        } catch {
        }
        if (!rfCs) continue;
        const ext = withAssets.ext_devices && typeof withAssets.ext_devices === "object" ? withAssets.ext_devices : {};
        ext.spiRegfiles = [...ext.spiRegfiles || [], isNrf ? { peripheral: "SPI1", cs: rfCs, size: 32, init: rfInitNrf, status: 0, framing: "nrf24" } : { peripheral: "SPI1", cs: rfCs, size: 128, init: rfInitMfrc, status: 0, framing: 0 }];
        withAssets.ext_devices = ext;
        rfCsPins.add(rfCs);
        this.f4RfWanted = true;
      }
    } catch {
    }
    try {
      for (const inst of this.instances.values()) {
        if (typeof inst?.onPWM !== "function") continue;
        if (typeof inst?.getPWMPinNames === "function") continue;
        const ext = withAssets.ext_devices && typeof withAssets.ext_devices === "object" ? withAssets.ext_devices : {};
        if (!ext.buzzer) ext.buzzer = { tim: "TIM3" };
        withAssets.ext_devices = ext;
        break;
      }
    } catch {
    }
    if (hasSpi) {
      const br = createSPIBridge(bridgeCtx);
      let lastMs = -1e9;
      const csPins = [];
      try {
        for (const inst of this.instances.values()) {
          if (typeof inst?.onSPIByte !== "function" && typeof inst?.onSPIByteExchange !== "function") continue;
          const pins = [];
          try {
            const p = inst?.pins;
            if (p && typeof p === "object") pins.push(...Object.keys(p));
          } catch {
          }
          const cands = pins.filter((p) => /^(CS|CSN|NSS|SS|STE|SCE)$/i.test(String(p || "").trim()));
          let found = null;
          for (const cp of [...cands, "CS", "CSN", "SCE"]) {
            try {
              const net = this.pinToNet?.get?.(`${inst?.id}:${cp}`);
              if (net === void 0) continue;
              for (const [node, netId] of this.pinToNet) {
                if (netId !== net) continue;
                const sep = node.indexOf(":");
                if (sep < 0) continue;
                if (node.slice(0, sep) !== this.boardId) continue;
                found = node.slice(sep + 1).toUpperCase();
                break;
              }
            } catch {
            }
            if (found) break;
          }
          if (found && !csPins.includes(found)) csPins.push(found);
        }
      } catch {
      }
      const spiHandlers = {
        onTransfer: (_ch, _tx, _rx) => {
          void _ch;
          void _tx;
          void _rx;
          try {
            const nowMs = this.getSimulatedTimeMs();
            if (nowMs - lastMs > 2) {
              try {
                br.frame(true);
              } catch {
              }
            }
            lastMs = nowMs;
          } catch {
          }
        },
        onByte: (ch, byte, respond) => {
          void ch;
          try {
            this.f4SpiHot = 4;
          } catch {
          }
          try {
            const r = br.exchange(Number(byte) & 255, 0);
            const live = this.sdModelLive === true && this.sdModelWanted === true;
            if (!live) {
              try {
                respond(r & 255);
              } catch {
              }
            }
          } catch {
          }
        }
      };
      try {
        this.f4SpiFine = true;
      } catch {
      }
      withAssets.spi = (csPins.length ? csPins.slice(0, 8) : [null]).map((csPin) => ({
        peripheral: "SPI1",
        ...csPin ? { cs: csPin } : {},
        onTransfer: spiHandlers.onTransfer,
        // B7 adaptation vs patch text: `this` not `self` — buildBusSpecs
        // is a class method with no `self` binding (verbatim self would
        // ReferenceError outside the try on every byte).
        onByte: (ch, byte, respond) => {
          if (this.f4RfLive === true && this.f4RfWanted === true && csPin && rfCsPins.has(csPin)) {
            try {
              br.exchange(Number(byte) & 255, 0);
            } catch {
            }
            try {
              this.f4SpiHot = 4;
            } catch {
            }
            return;
          }
          spiHandlers.onByte(ch, byte, respond);
        }
      }));
    }
  }
  /** FSMC BANK1 8080-device handler (create-time tap): decodes RS
   *  from offset bit 17, collects post-RAMWR pixels (cap 64), answers
   *  RDDID reads with 0x9341. Read answers are pushed in event order. */
  fsmcHandler(events, push) {
    try {
      const st = this.f4Fsmc = this.f4Fsmc || { lastCmd: -1, pixels: [], pushed: false };
      let ev;
      try {
        ev = Array.isArray(events) ? events : Array.from(events || []);
      } catch {
        ev = [];
      }
      const answers = [];
      for (let i = 0; i + 1 < ev.length; i += 2) {
        const hdr = Number(ev[i]) >>> 0;
        const val = Number(ev[i + 1]) & 65535;
        const write = (hdr >>> 31 & 1) === 1;
        const off = hdr & 1073741823;
        if (write) {
          if (off & 1 << 17) {
            if (st.lastCmd === 44 && st.pixels.length < 64) st.pixels.push(val);
          } else {
            st.lastCmd = val;
          }
        } else {
          answers.push(st.lastCmd === 4 ? 37697 : 0);
        }
      }
      if (answers.length && typeof push === "function") {
        try {
          push(answers);
        } catch {
        }
      }
    } catch {
    }
  }
  // ---- F4 one-wire (DHT22/DS18B20) fine stepping (P4 port) ----
  // Port of the F1 dhtFineEngaged/stepDhtFine/dhtPollInput design
  // (stm32f1-runner.ts 1068-1180 + 1246-1310), adapted: F4 GPIOA base
  // is 0x40020000 (+port*0x400), direction from MODER @+0x00 (2
  // bits/pin; output iff field != 00); periphRead exists on the F4
  // facade; accounting mirrors the SPI-hot 512-instr slices. Additive;
  // idle cost is one instance scan per tick when no DHT is present.
  /** Board steps per microsecond: F4 core clock per chip. */
  cyclesPerMicrosecond() {
    try {
      const c = String(this.chip || "").toLowerCase();
      if (c.includes("429")) return 72;
      if (c.includes("401")) return 84;
      if (c.includes("411")) return 100;
      return 168;
    } catch {
      return 168;
    }
  }
  /** True while any DHT-22 component has an active transaction
   * (WAKE negotiation, ACK, or bit send). The model exposes
   * isTransactionActive(); anything else never engages. */
  dhtFineEngaged() {
    try {
      if (this.f4DhtPresent === false) return false;
      for (const inst of this.instances.values()) {
        try {
          if (typeof inst?.isTransactionActive === "function" && inst.isTransactionActive()) return true;
        } catch {
        }
      }
    } catch {
    }
    return false;
  }
  /** Unified fine-stepping gate: while timing-sensitive models are on
   *  the board (I2C/SPI taps, PWMProtocol, OneWire, NeoPixel, USB host),
   *  coarse SysTick-sized slices quantize everything the facade drains
   *  per execute() call — I2C/SPI read fills land a transaction late
   *  (shift-by-one reads), DC/CS samples alias, sub-ms pulses (TM1637
   *  half-bits, HC-SR04 echo, DS18B20 slots, servo pulses) vanish.
   *  Presence is cached per boot (f4FinePresent, computed in
   *  loadFirmware's sink scan + tap-spec flags); the execute wrapper
   *  then slices at 512 instr (64 for NeoPixel bitbang) via
   *  stepDhtFine. Measured cost: ~3x wall on affected circuits only. */
  f4FineEngaged() {
    try {
      return this.f4FinePresent === true;
    } catch {
      return false;
    }
  }
  /** True while any one-wire model is on the board (even idle).
   * Gates coarse chunking for mid-tick WAKE detection; the fine gate
   * above decides slicing. */
  dhtPresent() {
    try {
      const cached = this.f4DhtPresent;
      if (cached === true) return true;
      if (cached === false) return false;
    } catch {
    }
    try {
      for (const inst of this.instances.values()) {
        try {
          if (typeof inst?.isTransactionActive === "function") return true;
        } catch {
        }
      }
    } catch {
    }
    return false;
  }
  /** Fine stepping for DHT transactions: 512-instr slices with
   * per-slice scheduler drain + GPIO poll, so release detection and
   * the model's ACK schedule meet the firmware's bit reads in the
   * same slot instead of quantizing to whole-tick batches.
   * Discipline mirrors F1 (retiredDelta): the facade reports the
   * CUMULATIVE instCount (verified in the vendored engine —
   * emulator.js accumulates `instCount += c`, zeroed only on reset),
   * so derive per-slice deltas via f4Delta; advance simCycleCount
   * per slice so the scheduler domain matches firmware timing 1:1,
   * then return ~0 so the base runLoop adds only its +1 floor
   * instead of double-counting the budget. */
  stepDhtFine(budget, slice = 512) {
    const mcu = this.mcu;
    if (!mcu) return 0;
    let remaining = Math.max(1, Math.floor(budget));
    let guard = 0;
    const maxSlices = 4096;
    while (remaining > 0 && guard++ < maxSlices) {
      const s = Math.min(slice, remaining);
      let r = null;
      try {
        r = mcu.execute(s);
      } catch {
        break;
      }
      const d = this.f4Delta(Number(r?.instCount), s);
      try {
        this.simCycleCount += d;
      } catch {
      }
      try {
        this.drainDueCallbacks();
      } catch {
      }
      try {
        this.pollGpioBidirectional();
      } catch {
      }
      remaining -= s;
      if (r?.stopped) break;
    }
    if (remaining > 0 && guard >= maxSlices) {
      try {
        const r3 = mcu.execute(remaining);
        this.f4Delta(Number(r3?.instCount), remaining);
      } catch {
      }
    }
    return 0;
  }
  /** SysTick-paced coarse chunking (pace breakthrough 2026-10-10).
   *  The model delivers at most ONE SysTick ISR per execute() call
   *  (nvic maybe_set_systick_intr_pending sets a single pending bit per
   *  system tick; INSTRUCTION_COUNT only decides *whether* it fires).
   *  One ~1M-instr call per 8ms tick capped guest time at ~49 ISRs/s
   *  wall no matter how fast the core ran (measured: 45 guest-ms/s at
   *  81 MIPS in-execute) — and the LOAD divider could never help (one
   *  pending bit per call either way: proven inert). Splitting the same
   *  budget into ~LOAD-sized slices gives each slice its own SysTick:
   *  identical instructions retired, N× the guest-ms rate, ~10µs of
   *  facade overhead per extra slice. Slice tracks the live LOAD
   *  (+64 margin; the strict `delta > period` needs it) so guest
   *  reconfiguration and the tickMHz rewrite stay correct; clamped to
   *  keep call counts sane. Returns the summed delta (base adds it once,
   *  exactly like the old single-call path). */
  stepCoarseChunked(total) {
    const mcu = this.mcu;
    if (!mcu) return 0;
    let slice = 2e5;
    try {
      const emu = this.mcu;
      if (emu && typeof emu.periphRead === "function") {
        const csr = emu.periphRead(3758153744, 4) >>> 0;
        const load = emu.periphRead(3758153748, 4) >>> 0;
        if (csr & 1 && (load & 16777215) > 0) {
          const want = (load & 16777215) + 64;
          const even = Math.ceil(total / 7);
          slice = Math.min(262144, Math.max(8192, Math.min(want, even)));
        }
      }
    } catch {
    }
    try {
      if (this.f4I2cFine) slice = Math.min(slice, 4096);
    } catch {
    }
    let done = 0;
    let remaining = Math.max(1, Math.floor(total));
    let guard = 0;
    while (remaining > 0 && guard++ < 256) {
      const c = Math.min(slice, remaining);
      let r = null;
      try {
        r = mcu.execute(c);
      } catch {
        break;
      }
      done += this.f4Delta(Number(r?.instCount), c);
      remaining -= c;
      if (r?.stopped) break;
    }
    return done;
  }
  /**
   * Base poll + release detection for bidirectional one-wire nets.
   * The engine's gpio change hooks fire on OUTPUT writes only, so a
   * firmware release to INPUT (DHT wake release → pull-up HIGH)
   * never publishes — the model would wait in WAKE_WAIT forever.
   * dhtPollInput() detects the release via the MODER bits and
   * emulates the pull-up the engine omits. Runs every tick via the
   * base runLoop and every slice via stepDhtFine; same-level dedup
   * keeps it a no-op when nothing moved.
   */
  pollGpioBidirectional() {
    try {
      super.pollGpioBidirectional();
    } catch {
    }
    try {
      this.dhtPollInput();
    } catch {
    }
  }
  /** GPIO MODER bit for a board pin (RM0090 §GPIO_MODER): true when
   * the firmware drives the pin as an output (field != 00). Null when
   * unreadable — callers treat null as unknown. */
  gpioPinIsOutput(pinId) {
    try {
      const raw = String(pinId || "").toUpperCase();
      const m = raw.match(/^P?([A-K])(\d{1,2})$/);
      if (!m) return null;
      const port = m[1], n = Number(m[2]);
      const emu = this.mcu;
      if (!emu || typeof emu.periphRead !== "function") return null;
      const base = 1073872896 + (port.charCodeAt(0) - 65) * 1024;
      const moder = emu.periphRead(base + 0, 4) >>> 0;
      return (moder >>> n * 2 & 3) !== 0;
    } catch {
      return null;
    }
  }
  /** Sample one-wire model drive on board pins netted to it and
   * publish edges the output-only change hooks miss (see above).
   * MODE-aware bus policy: while the firmware holds the pin as
   * OUTPUT, ODR-drive polling feeds the model (hooks are one-shot); once
   * firmware releases to INPUT, the runner IS the pull-up: push HIGH
   * while the model idles, or the model's driven level while it
   * drives (_drivingBus), and publish changes so the model sees
   * release + ACK edges. */
  dhtPollInput() {
    if (!this.mcu) return;
    if (this.f4DhtPresent === false) return;
    for (const [id, inst] of this.instances) {
      let bidi = false;
      try {
        bidi = typeof inst?.isTransactionActive === "function" || typeof inst?.onOneWireReset === "function";
      } catch {
        bidi = false;
      }
      if (!bidi) continue;
      let modelDriving = false;
      let modelHigh = true;
      try {
        modelDriving = !!inst?._drivingBus;
        const lv = Number(inst?._lastDrivenVoltage);
        if (Number.isFinite(lv)) modelHigh = lv > 1.8;
      } catch {
      }
      for (const cPin of ["DATA", "SDA", "DQ"]) {
        const net = this.pinToNet.get(`${id}:${cPin}`);
        if (net === void 0) continue;
        for (const [node, netId] of this.pinToNet) {
          if (netId !== net) continue;
          const sep = node.indexOf(":");
          if (sep < 0) continue;
          if (node.slice(0, sep) !== this.boardId) continue;
          const bPin = node.slice(sep + 1);
          const raw = String(bPin || "").toUpperCase();
          const mm = raw.match(/^P?([A-K])(\d{1,2})$/);
          if (!mm) continue;
          let inputMode = false;
          try {
            const emu = this.mcu;
            if (emu && typeof emu.periphRead === "function") {
              const base = 1073872896 + (mm[1].charCodeAt(0) - 65) * 1024;
              const moder = emu.periphRead(base + 0, 4) >>> 0;
              inputMode = (moder >>> Number(mm[2]) * 2 & 3) === 0;
            }
          } catch {
            continue;
          }
          if (!inputMode) {
            try {
              const emu = this.mcu;
              if (emu && typeof emu.periphRead === "function") {
                const base = 1073872896 + (mm[1].charCodeAt(0) - 65) * 1024;
                const odr = emu.periphRead(base + 20, 4) >>> 0;
                const low = (odr >>> Number(mm[2]) & 1) === 0;
                const key = `dht:${id}:${cPin}`;
                const cache = this.f4DhtDrive = this.f4DhtDrive || {};
                if (cache[key] !== low) {
                  cache[key] = low;
                  try {
                    inst.setPinVoltage?.(cPin, low ? 0 : 3.3);
                  } catch {
                  }
                  try {
                    inst.onPinStateChange?.(cPin, !low, Math.floor(this.simCycleCount || 0));
                  } catch {
                  }
                  try {
                    this.engine.setGpioInput?.(bPin, !low);
                  } catch {
                  }
                  this.pinStates[bPin] = !low;
                }
              }
            } catch {
            }
            continue;
          }
          const high = modelDriving ? modelHigh : true;
          try {
            this.engine.setGpioInput?.(bPin, high);
          } catch {
          }
          if (this.pinStates[bPin] !== !!high) {
            try {
              this.publishGpio(bPin, !!high);
            } catch {
            }
          }
          try {
            const cache = this.f4DhtDrive = this.f4DhtDrive || {};
            cache[`dht:${id}:${cPin}`] = false;
          } catch {
          }
        }
      }
    }
  }
  f4Delta(abs, fallback) {
    const a = Math.floor(Number(abs));
    const fb = Math.max(1, Math.floor(Number(fallback)) || 1);
    if (Number.isFinite(a) && a >= 0 && this.f4LastAbs >= 0 && a >= this.f4LastAbs) {
      const d = a - this.f4LastAbs;
      this.f4LastAbs = a;
      return Math.max(1, d);
    }
    if (Number.isFinite(a) && a >= 0) this.f4LastAbs = a;
    return fb;
  }
  /** Per-boot cached component ref (built in loadFirmware next to the
   *  ADC cache): drains must not scan the instance map every 8ms.
   *  Falls back to a live scan when the cache is absent (pre-boot),
   *  so the resolved sink is identical either way. */
  f4Sink(kind) {
    try {
      const s = this.f4Sinks;
      if (s && s[kind] !== void 0) return s[kind] || null;
    } catch {
    }
    try {
      for (const inst of this.instances.values()) {
        try {
          const t = String(inst?.type || "").toLowerCase();
          if (kind === "ltdc" && t === "openhw-ltdc-display") return inst;
          if (kind === "usb" && t === "openhw-usb-device") return inst;
        } catch {
        }
      }
    } catch {
    }
    return null;
  }
  /** Native→JS RTC mirror (see buildBusSpecs served-partition):
   *  model-served read addresses have no tap-slave spec (it would shadow
   *  the native regfile), so the JS RTC model never sees guest writes.
   *  Poll the native regfile and rebase the JS clock on change; the JS
   *  clock then ticks live from the guest-set time. Idle cost is one
   *  property read when no RTC mirror is cached. */
  drainRtc() {
    try {
      const inst = this.f4RtcMirror;
      if (!inst || typeof inst.onI2CWriteRegister !== "function") return;
      const mcu = this.mcu;
      const rg = mcu?.regfileGet;
      if (!mcu || typeof rg !== "function") return;
      const regs = [];
      for (let o = 0; o < 7; o++) {
        try {
          regs.push(Number(rg.call(mcu, "I2C1", o)) & 255);
        } catch {
          return;
        }
      }
      const key = regs.join(",");
      if (this.f4RtcKey === key) return;
      this.f4RtcKey = key;
      try {
        inst.onI2CWriteRegister(0, regs);
      } catch {
      }
    } catch {
    }
  }
  /** JS→native FT5336 touch mirror (see buildBusSpecs ftAddrs):
   *  the guest reads the engine regfile at 0x38 synchronously, so
   *  push the component touch image (TD_STATUS 0x02, TOUCH1
   *  XH/XL/YH/YL 0x03..0x06 — FocalTech FT5336 register map) into
   *  regs 0x02..0x06 whenever it changes. Idle cost: one property
   *  read when no touch instance is cached. */
  drainFt5336() {
    try {
      const inst = this.f4FtTouch;
      if (!inst || typeof inst.ft5336Register !== "function") return;
      const mcu = this.mcu;
      if (!mcu || typeof mcu.regfileSet !== "function") return;
      const vals = [];
      for (let r = 2; r <= 6; r++) {
        vals.push(Number(inst.ft5336Register(r)) & 255);
      }
      const key = vals.join(",");
      if (this.f4FtKey === key) return;
      this.f4FtKey = key;
      for (let i = 0; i < vals.length; i++) {
        try {
          mcu.regfileSet("I2C1", 2 + i, vals[i]);
        } catch {
        }
      }
    } catch {
    }
  }
  /** Push OS entropy words into the engine RNG pool (see boot seed).
   *  No-op when the facade lacks the binding (older bundles). */
  f4SeedRng(n) {
    try {
      const mcu = this.mcu;
      if (!mcu || typeof mcu.rngSeedEntropy !== "function") return;
      const count = Math.max(1, Math.min(64, Math.floor(n) || 0));
      let words = [];
      try {
        const arr = new Uint32Array(count);
        globalThis?.crypto?.getRandomValues?.(arr);
        words = Array.from(arr);
        if (words.every((w) => w === 0)) throw new Error("no crypto entropy");
      } catch {
        words = [];
        for (let i = 0; i < count; i++) {
          words.push(Math.floor(Math.random() * 4294967296) >>> 0);
        }
      }
      mcu.rngSeedEntropy(words);
    } catch {
    }
  }
  /** Per-boot cached PWM listener list (same predicates as the former
   *  per-drain scan): instances are static per boot, so the drain only
   *  walks the listeners instead of every instance. */
  f4PwmListeners() {
    try {
      const cached = this.f4PwmInsts;
      if (Array.isArray(cached)) return cached;
    } catch {
    }
    const out = [];
    try {
      for (const inst of this.instances.values()) {
        try {
          if (typeof inst?.onPWM !== "function") continue;
          if (typeof inst?.getPWMPinNames === "function") continue;
          out.push(inst);
        } catch {
        }
      }
    } catch {
    }
    return out;
  }
  /** Per-boot ADC net cache: nets never change mid-run, so resolve the
   *  board-pin nets + off-board drivers + rail targets + 3V3 nets once
   *  instead of scanning pinToNet (O(N²) string slicing) on every 8ms
   *  drain. Rebuilt every loadFirmware; the drain below only walks it. */
  buildAdcCache() {
    try {
      const pins = [
        "PA0",
        "PA1",
        "PA2",
        "PA3",
        "PA4",
        "PA5",
        "PA6",
        "PA7",
        "PB0",
        "PB1",
        "PC0",
        "PC1",
        "PC2",
        "PC3",
        "PC4",
        "PC5"
      ];
      const chFor = {
        PA0: 0,
        PA1: 1,
        PA2: 2,
        PA3: 3,
        PA4: 4,
        PA5: 5,
        PA6: 6,
        PA7: 7,
        PB0: 8,
        PB1: 9,
        PC0: 10,
        PC1: 11,
        PC2: 12,
        PC3: 13,
        PC4: 14,
        PC5: 15
      };
      const boardNetOf = /* @__PURE__ */ new Map();
      const boardPinsOnNet = /* @__PURE__ */ new Map();
      const driversOnNet = /* @__PURE__ */ new Map();
      const netsWith3V3 = /* @__PURE__ */ new Set();
      for (const pin of pins) boardNetOf.set(pin, void 0);
      for (const [node, netId] of this.pinToNet) {
        try {
          const sep = node.indexOf(":");
          if (sep < 0) continue;
          const id = node.slice(0, sep);
          const pn = node.slice(sep + 1);
          const up = pn.toUpperCase();
          if (id === this.boardId) {
            if (boardNetOf.has(up)) boardNetOf.set(up, netId);
            let set = boardPinsOnNet.get(netId);
            if (!set) {
              set = /* @__PURE__ */ new Set();
              boardPinsOnNet.set(netId, set);
            }
            set.add(up);
            if (/3V3/i.test(pn)) netsWith3V3.add(netId);
          } else {
            const inst = this.instances.get(id);
            if (!inst) continue;
            let arr = driversOnNet.get(netId);
            if (!arr) {
              arr = [];
              driversOnNet.set(netId, arr);
            }
            arr.push({ inst, pin: pn });
          }
        } catch {
        }
      }
      const pinRecs = pins.map((pin) => ({ pin, ch: chFor[pin], netId: boardNetOf.get(pin) }));
      const rails = [];
      for (const inst of this.instances.values()) {
        try {
          if (typeof inst?.getPinVoltage !== "function") continue;
          for (const nm of ["VCC", "1"]) {
            try {
              const key = `${inst?.id}:${nm}`;
              rails.push({ inst, nm, netId: this.pinToNet.get(key) });
            } catch {
            }
          }
        } catch {
        }
      }
      this.f4AdcCache = { pins: pinRecs, driversOnNet, boardPinsOnNet, netsWith3V3, rails };
    } catch {
      try {
        this.f4AdcCache = null;
      } catch {
      }
    }
  }
  /** True when this chip has Ethernet silicon (F407 family + F429). */
  get f4EthCapable() {
    const c = String(this.chip || "").toLowerCase();
    return c.includes("407") || c.includes("429");
  }
  makeEngine() {
    const self2 = this;
    const txQueue = [];
    const gpioUnsubs = [];
    return {
      async loadFirmware(firmware, _boardType) {
        const engineMod = await importEngine(
          "stm32f4-emu/site/stm32f4.js",
          "/vendor/board-engines/stm32f4-emu/site/stm32f4.js"
        );
        const bindingsMod = await importEngine(
          "stm32f4-emu/site/vendor/stm32_periph_wasm.js",
          "/vendor/board-engines/stm32f4-emu/site/vendor/stm32_periph_wasm.js"
        );
        const { STM32F4 } = engineMod ?? {};
        const bindings = bindingsMod;
        try {
          self2.sdModelWanted = false;
          self2.sdModelLive = typeof bindingsMod?.add_spi_sd_card === "function";
        } catch {
          try {
            self2.sdModelLive = false;
          } catch {
          }
        }
        try {
          self2.f4RfLive = typeof bindingsMod?.add_spi_regfile === "function";
        } catch {
          try {
            self2.f4RfLive = false;
          } catch {
          }
        }
        if (!STM32F4) {
          console.warn("[Stm32f4Runner] engine unavailable (test env?) — idle.");
          return;
        }
        let svdXml;
        let wasmBytes;
        const svdName = f4SvdFor(self2.chip);
        try {
          const [svdRes, wasmRes] = await Promise.all([
            fetch(`/vendor/board-engines/stm32f4-emu/site/vendor/${svdName}`).catch(() => null),
            fetch("/wasm/stm32_periph_wasm_bg.wasm").catch(() => null)
          ]);
          let res = svdRes && svdRes.ok ? svdRes : null;
          if (!res) {
            try {
              const fb = await fetch(`/vendor/${svdName}`).catch(() => null);
              if (fb && fb.ok) res = fb;
            } catch {
            }
          }
          if (!res) {
            try {
              const fb = await fetch("/vendor/stm32f407.svd").catch(() => null);
              if (fb && fb.ok) res = fb;
            } catch {
            }
          }
          if (res) svdXml = await res.text();
          if (wasmRes && wasmRes.ok) wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
        } catch {
        }
        const withAssets = {
          chip: self2.chip,
          bindings,
          uart_addr: f4SerialUsart(self2.chip) === 2 ? 1073759232 : 1073811456,
          enable_irqs: true
        };
        try {
          const battrs = self2.compAttrById?.get?.(self2.boardId) || {};
          const tbAttr = String(battrs?.tb ?? "").toLowerCase();
          const tbOff = tbAttr === "off" || tbAttr === "0" || tbAttr === "false";
          if (!tbOff) {
            withAssets.tb = true;
            withAssets.tbMinRun = 600;
          }
        } catch {
        }
        try {
          const battrs = self2.compAttrById?.get?.(self2.boardId) || {};
          const sd = battrs?.sdio;
          const n = sd === true ? 16 : Math.floor(Number(sd) || 0);
          if (n > 0) withAssets.sdioBlocks = Math.min(1024, n);
        } catch {
        }
        if (svdXml) withAssets.svdXml = svdXml;
        if (wasmBytes) withAssets.wasmInit = wasmBytes;
        try {
          let wantSd = false;
          try {
            for (const inst of self2.instances.values()) {
              const t = String(inst?.type || "").toLowerCase();
              if (t === "openhw-sd-card" || t.includes("sd_card") || t.includes("-sd")) {
                wantSd = true;
                break;
              }
            }
          } catch {
          }
          if (wantSd) {
            const r = await fetch("/firmware/sd/fat16.img").catch(() => null);
            if (r && r.ok) {
              self2.sdImageBytes = new Uint8Array(await r.arrayBuffer());
            }
          }
        } catch {
        }
        try {
          self2.buildBusSpecs(withAssets);
        } catch {
        }
        try {
          const battrs = self2.compAttrById?.get?.(self2.boardId) || {};
          const ethIrqAttr = String(battrs?.ethIrq ?? "").toLowerCase();
          const wantIrq = ethIrqAttr === "on" || ethIrqAttr === "1" || ethIrqAttr === "true";
          if (wantIrq && /407|429/.test(String(self2.chip || ""))) {
            withAssets.irq_eth = true;
          }
        } catch {
        }
        try {
          withAssets.onTx = (frame) => {
            try {
              if (!self2.netLink || !frame) return;
              const u8 = frame instanceof Uint8Array ? frame.slice() : new Uint8Array(frame);
              if (u8.length < 14 || u8.length > 1600) return;
              self2.netTx.push(u8);
              if (self2.netTx.length > 256) self2.netTx.shift();
            } catch {
            }
          };
        } catch {
        }
        try {
          delete self2.f4Dcmi;
          delete self2.f4Qspi;
          delete self2.f4Fsmc;
          delete self2.f4SaiDone;
          delete self2.f4SaiAcc;
          delete self2.f4TickDiv;
          delete self2.f4TickRaw;
          delete self2.f4TickApplied;
          delete self2.f4LastAbs;
          delete self2.f4Sinks;
          delete self2.f4PwmInsts;
          delete self2.f4DhtPresent;
          delete self2.f4FinePresent;
          delete self2.f4NeoPresent;
          delete self2.f4SpiFine;
          delete self2.f4I2cFine;
          delete self2.f4I2cBusy;
          delete self2.f4RtcMirror;
          delete self2.f4RtcKey;
          delete self2.f4DhtDrive;
          delete self2.f4FtTouch;
          delete self2.f4FtKey;
          delete self2.f4RfLive;
          delete self2.f4RfWanted;
          delete self2.f4SaiTick;
          delete self2.f4NeedsLevel;
          delete self2.f4AdcLast;
          delete self2.f4DrainCount;
          let cell = "";
          for (const inst of self2.instances.values()) {
            try {
              if (String(inst?.type || "").toLowerCase() === "openhw-ltdc-display") {
                cell = String(self2.compAttrById?.get?.(inst?.id)?.cell || "").toLowerCase();
                break;
              }
            } catch {
            }
          }
          self2.f4Cell = cell;
          if (cell === "dcmi") {
            withAssets.cameraFrame = { width: 4, height: 4, pixels: f4DcmiPattern() };
          } else if (cell === "qspi") {
            withAssets.qspiImage = f4QspiImage();
          } else if (cell === "fsmc") {
            const ed = withAssets.ext_devices = withAssets.ext_devices || {};
            const devs = ed.fsmcDevices = ed.fsmcDevices || [];
            devs.push({
              bank: 0,
              handler: (events, push) => {
                try {
                  self2.fsmcHandler(events, push);
                } catch {
                }
              }
            });
          }
          try {
            const ed2 = withAssets.ext_devices = withAssets.ext_devices || {};
            if (ed2.speaker === void 0) ed2.speaker = true;
          } catch {
          }
          try {
            let ltdcSink = null, usbSink = null, rtcMirror = null, ftTouch = null;
            const pwmInsts = [];
            let dhtPresent = false;
            let finePresent = false;
            let neoPresent = false;
            for (const inst of self2.instances.values()) {
              try {
                const t = String(inst?.type || "").toLowerCase();
                if (t === "openhw-ltdc-display" && !ltdcSink) ltdcSink = inst;
                else if (t === "openhw-usb-device" && !usbSink) usbSink = inst;
                else if ((t === "openhw-ds1307-rtc" || t === "wokwi-ds1307-rtc") && !rtcMirror && typeof inst?.onI2CWriteRegister === "function") rtcMirror = inst;
                else if (t === "openhw-ili9341-touch" && !ftTouch && typeof inst?.ft5336Register === "function") ftTouch = inst;
                try {
                  if (typeof inst?.onPWM === "function" && typeof inst?.getPWMPinNames !== "function") pwmInsts.push(inst);
                } catch {
                }
                try {
                  if (typeof inst?.isTransactionActive === "function") dhtPresent = true;
                } catch {
                }
                try {
                  const anyFn = (...ns) => ns.some((n) => typeof inst?.[n] === "function");
                  if (anyFn("getPWMPinNames", "onOneWireReset", "onNeoPixelFrame", "onI2CStart", "onSPIByte", "onSPIByteExchange")) finePresent = true;
                  if (typeof inst?.onNeoPixelFrame === "function") neoPresent = true;
                  if (t.includes("usb-device")) finePresent = true;
                  if (t.includes("hc-sr04") || t.includes("tm1637") || t.includes("hp4067")) finePresent = true;
                } catch {
                }
              } catch {
              }
            }
            self2.f4Sinks = { ltdc: ltdcSink, usb: usbSink };
            self2.f4FtTouch = ftTouch || null;
            try {
              delete self2.f4FtKey;
            } catch {
            }
            self2.f4RtcMirror = rtcMirror || null;
            try {
              delete self2.f4RtcKey;
            } catch {
            }
            self2.f4PwmInsts = pwmInsts;
            self2.f4DhtPresent = dhtPresent;
            try {
              if (self2.f4I2cFine || self2.f4SpiFine) finePresent = true;
            } catch {
            }
            try {
              if (dhtPresent && !neoPresent && !self2.f4SpiFine && !self2.f4I2cFine) finePresent = false;
            } catch {
            }
            self2.f4FinePresent = finePresent;
            self2.f4NeoPresent = neoPresent;
          } catch {
          }
          try {
            self2.buildAdcCache();
          } catch {
          }
          try {
            let need = false;
            const seen = /* @__PURE__ */ new Map();
            for (const [node, netId] of self2.pinToNet) {
              let e = seen.get(netId);
              if (!e) {
                e = { board: false, cap: false };
                seen.set(netId, e);
              }
              const sep = node.indexOf(":");
              if (sep < 0) continue;
              if (node.slice(0, sep) === self2.boardId) {
                e.board = true;
                continue;
              }
              try {
                const inst = self2.instances.get(node.slice(0, sep));
                if (inst && typeof inst?.getPinVoltage === "function" && typeof inst?.setPinVoltage === "function") e.cap = true;
              } catch {
              }
            }
            for (const e of seen.values()) {
              if (!e.board && e.cap) {
                need = true;
                break;
              }
            }
            self2.f4NeedsLevel = need;
          } catch {
            try {
              self2.f4NeedsLevel = true;
            } catch {
            }
          }
        } catch {
        }
        const s = String(firmware || "").trim();
        const decode = () => {
          if (!s) return null;
          if (s.startsWith("ELFBASE64:")) return { kind: "elf", data: b64ToU8(s.slice("ELFBASE64:".length)) };
          if (s.startsWith("UF2BASE64:")) return null;
          if (s.startsWith(":")) return { kind: "hex", data: s };
          try {
            const raw = b64ToU8(s);
            if (raw.length > 4 && raw[0] === 127 && raw[1] === 69 && raw[2] === 76 && raw[3] === 70) {
              return { kind: "elf", data: raw };
            }
            return { kind: "bin", data: raw };
          } catch {
            return null;
          }
        };
        const fw0 = decode();
        let fw = fw0;
        if (!fw && s.startsWith("FIXEDBIN:")) {
          try {
            const url = s.slice("FIXEDBIN:".length).trim();
            const r = await fetch(url).catch(() => null);
            if (r && r.ok) fw = { kind: "bin", data: new Uint8Array(await r.arrayBuffer()) };
          } catch {
          }
        }
        if (!fw) {
          self2.mcu = await STM32F4._create(withAssets);
        } else if (fw.kind === "elf") {
          self2.mcu = await STM32F4.fromELF(fw.data, withAssets);
        } else if (fw.kind === "hex") {
          self2.mcu = await STM32F4.fromHex(fw.data, withAssets);
        } else {
          self2.mcu = await STM32F4.fromBin(fw.data, withAssets);
        }
        try {
          self2.mcu.usart1.onData = (b) => {
            txQueue.push(b & 255);
          };
        } catch {
        }
        try {
          self2.startF4NetLink();
        } catch {
        }
        try {
          self2.mcu.usart2.onData = (b) => {
            txQueue.push(b & 255);
          };
        } catch {
        }
        try {
          self2.f4SeedRng(16);
        } catch {
        }
        self2.hookGpio(gpioUnsubs);
      },
      stepBudget(budget) {
        if (!self2.mcu) return 0;
        try {
          const total = Math.max(1, Math.floor(budget));
          try {
            if (self2.dhtFineEngaged?.()) return self2.stepDhtFine(total);
          } catch {
          }
          try {
            if (self2.f4I2cBusy) return self2.stepDhtFine(total, 64);
          } catch {
          }
          try {
            if (self2.f4FineEngaged?.()) {
              const sl = self2.f4NeoPresent ? 16 : 512;
              return self2.stepDhtFine(total, sl);
            }
          } catch {
          }
          if (!(self2.f4SpiHot > 0) || total <= 512) {
            let hasDht = false;
            try {
              hasDht = !!self2.dhtPresent?.();
            } catch {
              hasDht = false;
            }
            if (!hasDht) {
              return self2.stepCoarseChunked(total);
            }
            let coarseDone = 0;
            let remaining = total;
            while (remaining > 0) {
              const c = Math.min(2e4, remaining);
              let r = null;
              try {
                r = self2.mcu.execute(c);
              } catch {
                break;
              }
              coarseDone += self2.f4Delta(Number(r?.instCount), c);
              remaining -= c;
              if (r?.stopped) break;
              try {
                self2.pollGpioBidirectional();
              } catch {
              }
              try {
                if (remaining > 0 && self2.dhtFineEngaged?.()) {
                  try {
                    self2.stepDhtFine(remaining);
                  } catch {
                  }
                  remaining = 0;
                  break;
                }
              } catch {
              }
            }
            return coarseDone || 0;
          }
          self2.f4SpiHot--;
          let done = 0;
          let guarded = 0;
          while (done < total && guarded < 2048) {
            guarded++;
            const chunk = Math.min(512, total - done);
            let stepped = 0;
            try {
              const r = self2.mcu.execute(chunk);
              stepped = self2.f4Delta(Number(r?.instCount), chunk);
            } catch {
              break;
            }
            done += Math.max(1, stepped);
            try {
              if (done < total && self2.dhtFineEngaged?.()) {
                try {
                  self2.stepDhtFine(total - done);
                } catch {
                }
                break;
              }
            } catch {
            }
          }
          return done || 0;
        } catch {
          return 0;
        }
      },
      drainUartOut() {
        try {
          self2.pumpF4NetLink();
        } catch {
        }
        try {
          if (self2.f4NeedsLevel !== false) {
            levelPassiveNets(self2.boardId, self2.pinToNet, self2.instances);
          }
        } catch {
        }
        try {
          self2.f4DrainCount = (Number(self2.f4DrainCount) || 0) + 1;
        } catch {
        }
        try {
          self2.drainRtc();
        } catch {
        }
        try {
          self2.drainFt5336();
        } catch {
        }
        try {
          const emu = self2.mcu;
          if (emu && typeof emu.periphRead === "function" && typeof emu.rngEntropyAvail === "function" && emu.periphRead(1342572544, 4) >>> 0 & 4) {
            if ((Number(emu.rngEntropyAvail()) || 0) < 8) self2.f4SeedRng(8);
          }
        } catch {
        }
        try {
          let div = Number(self2.f4TickDiv) || 0;
          if (!div) {
            const chipMHz = /429/.test(self2.chip) ? 180 : /401/.test(self2.chip) ? 84 : /411/.test(self2.chip) ? 100 : 168;
            const battrs = self2.compAttrById?.get?.(self2.boardId) || {};
            const want = Math.floor(Number(battrs?.tickMHz) || 0);
            div = want > 0 && want < chipMHz ? Math.min(32, Math.max(1, Math.round(chipMHz / want))) : 1;
            self2.f4TickDiv = div;
          }
          if (div > 1) {
            const emu = self2.mcu;
            if (emu && typeof emu.periphRead === "function" && typeof emu.periphWrite === "function") {
              let csr = 0, load = 0;
              try {
                csr = emu.periphRead(3758153744, 4) >>> 0;
                load = emu.periphRead(3758153748, 4) >>> 0;
              } catch {
                csr = 0;
                load = 0;
              }
              const lastRaw = Number(self2.f4TickRaw) || 0;
              const lastApplied = Number(self2.f4TickApplied) || 0;
              if (csr & 1 && load > div && load !== lastRaw && load !== lastApplied) {
                const divided = Math.max(1, Math.floor(load / div));
                self2.f4TickRaw = load;
                self2.f4TickApplied = divided;
                try {
                  emu.periphWrite(3758153748, 4, divided);
                  emu.periphWrite(3758153744, 4, csr >>> 0);
                  const tag = `F4CLK:div=${div} `;
                  for (let i = 0; i < tag.length; i++) {
                    try {
                      self2.emitTxByte(tag.charCodeAt(i), "uart0");
                    } catch {
                      break;
                    }
                  }
                } catch {
                }
              }
            }
          }
        } catch {
        }
        try {
          const buzz = self2.mcu?.buzzer;
          const duty = Number(buzz?.duty) || 0;
          const freq = Number(buzz?.freq) || 0;
          const tdiv = Number(self2.f4TickDiv) || 1;
          const freqTrue = tdiv > 1 ? freq / tdiv : freq;
          if (duty > 0 && freqTrue > 0) {
            for (const inst of self2.f4PwmListeners()) {
              try {
                if (typeof inst?.onPWM !== "function") continue;
                if (typeof inst?.getPWMPinNames === "function") continue;
                for (const pn of ["A", "ANODE", "+"]) {
                  try {
                    inst.onPWM(pn, { dutyCycle: Math.max(0, Math.min(1, duty)), frequencyHz: freqTrue });
                  } catch {
                  }
                }
              } catch {
              }
            }
            try {
              self2.f4FeedTapPwm?.(Math.max(0, Math.min(1, duty)), freqTrue);
            } catch {
            }
          }
        } catch {
        }
        try {
          const mcu = self2.mcu;
          const cache = self2.f4AdcCache;
          if (mcu && typeof mcu.setAdcChannel === "function" && cache) {
            for (const rt of cache.rails) {
              try {
                let v = 0;
                try {
                  v = Number(rt.inst?.getPinVoltage?.(rt.nm)) || 0;
                } catch {
                  continue;
                }
                if (v > 0.2) continue;
                if (rt.netId === void 0) continue;
                if (cache.netsWith3V3.has(rt.netId)) {
                  try {
                    rt.inst?.setPinVoltage?.(rt.nm, 3.3);
                  } catch {
                  }
                }
              } catch {
              }
            }
            for (const rec of cache.pins) {
              try {
                let volts = null;
                if (rec.netId !== void 0) {
                  const dr = cache.driversOnNet.get(rec.netId);
                  if (dr) {
                    for (const d of dr) {
                      try {
                        const v = Number(d.inst?.getPinVoltage?.(d.pin));
                        if (Number.isFinite(v)) {
                          volts = v;
                          break;
                        }
                      } catch {
                      }
                    }
                  }
                  if (volts === null) {
                    const bp = cache.boardPinsOnNet.get(rec.netId);
                    if (bp && (bp.has("PA4") || bp.has("PA5"))) {
                      try {
                        const emu = self2.mcu;
                        let cr = 0, d1 = 0, d2 = 0, ok = false;
                        try {
                          if (emu && typeof emu.periphRead === "function") {
                            cr = emu.periphRead(1073771520, 4) >>> 0;
                            d1 = emu.periphRead(1073771564, 4) >>> 0;
                            d2 = emu.periphRead(1073771568, 4) >>> 0;
                            ok = true;
                          }
                        } catch {
                          ok = false;
                        }
                        if (ok) {
                          if (bp.has("PA4") && cr & 1) volts = (d1 & 4095) / 4095 * 3.3;
                          else if (bp.has("PA5") && cr & 65536) volts = (d2 & 4095) / 4095 * 3.3;
                        }
                      } catch {
                      }
                    }
                  }
                }
                if (volts !== null) {
                  try {
                    const q = Math.max(0, Math.min(4095, Math.round(volts / 3.3 * 4095)));
                    const last = self2.f4AdcLast;
                    if (!last || last[rec.ch] !== q) {
                      mcu.setAdcChannel("ADC1", rec.ch, q);
                      try {
                        const m = last || (self2.f4AdcLast = {});
                        m[rec.ch] = q;
                      } catch {
                      }
                    }
                  } catch {
                  }
                }
              } catch {
              }
            }
          }
        } catch {
        }
        try {
          const sink = self2.f4Sink("ltdc");
          const disp = self2.mcu?.display;
          if (sink && disp && typeof disp.ltdc === "function") {
            const now = Date.now();
            if (now - Number(self2.f4LtdcLast || 0) > 200) {
              self2.f4LtdcLast = now;
              let fr = null;
              try {
                fr = disp.ltdc();
              } catch {
                fr = null;
              }
              if (fr && Number(fr.w) > 0 && Number(fr.h) > 0 && fr.fb) {
                const W = Math.floor(Number(fr.w));
                const H = Math.floor(Number(fr.h));
                if (W > 0 && H > 0 && W * H <= 64 * 1024) {
                  const raw = fr.fb;
                  let hsh = W * 31 + H | 0;
                  const step = 64;
                  for (let i = 0; i < raw.length; i += step) hsh = hsh * 33 ^ raw[i] | 0;
                  if (hsh !== Number(self2.f4LtdcHash)) {
                    self2.f4LtdcHash = hsh;
                    const n = W * H;
                    const px = new Array(n);
                    if (String(fr.pf || "").toUpperCase().startsWith("RGB565")) {
                      for (let i = 0; i < n; i++) {
                        const v = (raw[i * 2] | raw[i * 2 + 1] << 8) & 65535;
                        const r5 = v >> 11 & 31, g6 = v >> 5 & 63, b5 = v & 31;
                        px[i] = ((r5 << 3 | r5 >> 2) << 16 | (g6 << 2 | g6 >> 4) << 8 | (b5 << 3 | b5 >> 2)) >>> 0;
                      }
                    } else {
                      for (let i = 0; i < n; i++) {
                        px[i] = (raw[i * 4 + 2] << 16 | raw[i * 4 + 1] << 8 | raw[i * 4]) >>> 0;
                      }
                    }
                    try {
                      sink.onRgbFrame?.(W, H, px);
                    } catch {
                    }
                  }
                }
              }
            }
          }
        } catch {
        }
        try {
          const usink = self2.f4Sink("usb");
          const mcu = self2.mcu;
          if (usink && mcu && typeof mcu.usbInjectSetup === "function") {
            const st = self2.f4Usb = self2.f4Usb || { phase: "init", waits: 0, rx: 0, echo: "", link: "" };
            try {
              let chunk = "";
              const qlen = Math.min(txQueue.length, 1024);
              for (let i = 0; i < qlen; i++) chunk += String.fromCharCode(txQueue[i] & 255);
              if (chunk) st.uart = (String(st.uart || "") + chunk).slice(-8e3);
            } catch {
            }
            const uart = String(st.uart || "");
            const say = (line) => {
              try {
                const tag = line + "\n";
                for (let i = 0; i < tag.length; i++) {
                  try {
                    self2.emitTxByte(tag.charCodeAt(i), "usbhost");
                  } catch {
                    break;
                  }
                }
              } catch {
              }
            };
            const report = (link) => {
              try {
                if (st.link !== link || st.repRx !== st.rx || st.repEcho !== st.echo) {
                  st.link = link;
                  st.repRx = st.rx;
                  st.repEcho = st.echo;
                  usink.onUsbState?.(link, st.rx, st.echo);
                }
              } catch {
              }
            };
            const fail = (msg) => {
              st.phase = "dead";
              try {
                say("USB_HOST:FAIL " + msg);
              } catch {
              }
            };
            const takeIn = (ep) => {
              try {
                const status = Number(mcu.usbInStatus(ep)) || 0;
                if (status === 2) return "STALL";
                if (status === 1) return Array.from(mcu.usbTakeIn(ep) || []);
              } catch {
              }
              return null;
            };
            let justOut = false;
            const outZlp = (ep) => {
              justOut = true;
              try {
                mcu.usbInjectOut(ep, []);
              } catch {
              }
            };
            const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
            const HELLO = [72, 101, 108, 108, 111, 85, 83, 66];
            const WORLD = [87, 111, 114, 108, 100, 33, 33, 33];
            const bump = () => {
              st.waits = Number(st.waits || 0) + 1;
              return Number(st.waits) > 3e3;
            };
            if (st.phase !== "init" && st.phase !== "waitRst" && Number(st.rdbackN || 0) < 25) {
              st.rdbackN = Number(st.rdbackN || 0) + 1;
              try {
                console.log(`[USBDBG] rdback#${st.rdbackN} phase=${st.phase} GINTSTS=0x${(Number(mcu.read32?.(1342177300)) >>> 0).toString(16)}`);
              } catch {
              }
            }
            const dbg = (m) => {
              try {
                console.log(`[USBDBG] phase=${st.phase} waits=${st.waits} ${m}`);
              } catch {
              }
            };
            report(uart.includes("USB enum done") ? "enumerated" : st.phase === "init" || st.phase === "waitRst" ? "init" : "reset");
            for (let drain = 0; drain < 24; drain++) {
              const beforePhase = st.phase;
              justOut = false;
              switch (st.phase) {
                case "init":
                  if (uart.includes("USB init done")) {
                    try {
                      mcu.usbReset();
                    } catch {
                    }
                    dbg("init marker seen -> usbReset called");
                    say("USB_HOST:reset");
                    st.phase = "waitRst";
                    st.waits = 0;
                  } else if (bump()) fail("no init marker");
                  break;
                case "waitRst":
                  if (uart.includes("USBRST")) {
                    try {
                      mcu.usbEnumerated();
                    } catch {
                    }
                    try {
                      dbg(`USBRST marker seen -> usbEnumerated called; GINTSTSNow=0x${(Number(mcu.read32?.(1342177300)) >>> 0).toString(16)}`);
                    } catch {
                      dbg("USBRST marker seen -> usbEnumerated called");
                    }
                    st.phase = "setupDev";
                    st.waits = 0;
                  } else if (bump()) fail("no USBRST");
                  break;
                case "setupDev":
                  try {
                    mcu.usbInjectSetup([128, 6, 0, 1, 0, 0, 64, 0]);
                  } catch {
                    fail("setup inject");
                    break;
                  }
                  st.phase = "takeDev";
                  st.waits = 0;
                  break;
                case "takeDev": {
                  const r = takeIn(0);
                  if (r === "STALL") fail("STALL on device desc");
                  else if (Array.isArray(r)) {
                    if (r[1] !== 1 || r.length < 18) fail("bad device desc");
                    else {
                      outZlp(0);
                      st.phase = "setupCfg";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("device desc timeout");
                  break;
                }
                case "setupCfg":
                  try {
                    mcu.usbInjectSetup([128, 6, 0, 2, 0, 0, 255, 0]);
                  } catch {
                    fail("setup inject");
                    break;
                  }
                  st.phase = "takeCfg";
                  st.waits = 0;
                  break;
                case "takeCfg": {
                  const r = takeIn(0);
                  if (r === "STALL") fail("STALL on config desc");
                  else if (Array.isArray(r)) {
                    const total = (r[2] | r[3] << 8) >>> 0;
                    if (r[1] !== 2 || total !== 67 || r.length !== 67 || r[4] !== 2) fail("bad config desc");
                    else {
                      outZlp(0);
                      st.phase = "setupLang";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("config desc timeout");
                  break;
                }
                case "setupLang":
                  try {
                    mcu.usbInjectSetup([128, 6, 0, 3, 0, 0, 255, 0]);
                  } catch {
                    fail("setup inject");
                    break;
                  }
                  st.phase = "takeLang";
                  st.waits = 0;
                  break;
                case "takeLang": {
                  const r = takeIn(0);
                  if (r === "STALL") fail("STALL on lang string");
                  else if (Array.isArray(r)) {
                    if (!eq(r.slice(0, 4), [4, 3, 9, 4])) fail("bad lang string");
                    else {
                      outZlp(0);
                      st.phase = "setupStall";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("lang string timeout");
                  break;
                }
                case "setupStall":
                  try {
                    mcu.usbInjectSetup([128, 6, 9, 3, 0, 0, 255, 0]);
                  } catch {
                    fail("setup inject");
                    break;
                  }
                  st.phase = "waitStall";
                  st.waits = 0;
                  break;
                case "waitStall": {
                  let s0 = 0;
                  try {
                    s0 = Number(mcu.usbInStatus(0)) || 0;
                  } catch {
                    s0 = 0;
                  }
                  if (s0 === 2 || uart.includes("USB stall set")) {
                    st.phase = "waitStallClear";
                    st.waits = 0;
                  } else if (bump()) fail("no STALL on missing string");
                  break;
                }
                case "waitStallClear": {
                  let si = 0, so = 0;
                  try {
                    si = Number(mcu.usbInStatus(0)) || 0;
                    so = Number(mcu.usbOutStatus(0)) || 0;
                  } catch {
                  }
                  if (uart.includes("USB stall clear") && si !== 2 && so !== 2) {
                    st.phase = "setupAddr";
                    st.waits = 0;
                  } else if (bump()) fail("STALL stuck");
                  break;
                }
                case "setupAddr":
                  try {
                    mcu.usbInjectSetup([0, 5, 5, 0, 0, 0, 0, 0]);
                  } catch {
                    fail("setup inject");
                    break;
                  }
                  st.phase = "takeAddr";
                  st.waits = 0;
                  break;
                case "takeAddr": {
                  const r = takeIn(0);
                  if (Array.isArray(r)) {
                    if (r.length !== 0) fail("SET_ADDRESS should ZLP");
                    else {
                      st.phase = "setupCfg1";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("SET_ADDRESS timeout");
                  break;
                }
                case "setupCfg1":
                  try {
                    mcu.usbInjectSetup([0, 9, 1, 0, 0, 0, 0, 0]);
                  } catch {
                    fail("setup inject");
                    break;
                  }
                  st.phase = "takeCfg1";
                  st.waits = 0;
                  break;
                case "takeCfg1": {
                  const r = takeIn(0);
                  if (Array.isArray(r)) {
                    if (r.length !== 0) fail("SET_CONFIGURATION should ZLP");
                    else {
                      st.phase = "setupLine";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("SET_CONFIGURATION timeout");
                  break;
                }
                case "setupLine":
                  try {
                    mcu.usbInjectSetup([33, 34, 3, 0, 0, 0, 0, 0]);
                  } catch {
                    fail("setup inject");
                    break;
                  }
                  st.phase = "takeLine";
                  st.waits = 0;
                  break;
                case "takeLine": {
                  const r = takeIn(0);
                  if (Array.isArray(r)) {
                    if (r.length !== 0) fail("SET_LINE_STATE should ZLP");
                    else {
                      try {
                        mcu.usbInjectSetup([33, 32, 0, 0, 7, 0, 0, 0]);
                        mcu.usbInjectOut(0, [0, 194, 1, 0, 0, 0, 8]);
                      } catch {
                        fail("line coding inject");
                        break;
                      }
                      st.phase = "takeLineData";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("SET_LINE_STATE timeout");
                  break;
                }
                case "takeLineData": {
                  const r = takeIn(0);
                  if (Array.isArray(r)) {
                    if (r.length !== 0) fail("SET_LINE_CODING status should ZLP");
                    else {
                      st.phase = "echo1";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("SET_LINE_CODING timeout");
                  break;
                }
                case "echo1":
                  try {
                    mcu.usbInjectOut(1, HELLO);
                  } catch {
                    fail("bulk inject");
                    break;
                  }
                  st.phase = "takeEcho1";
                  st.waits = 0;
                  break;
                case "takeEcho1": {
                  const r = takeIn(1);
                  if (r === "STALL") fail("STALL on EP1");
                  else if (Array.isArray(r)) {
                    if (!eq(r, HELLO)) fail("echo1 mismatch");
                    else {
                      st.rx = Number(st.rx || 0) + 8;
                      st.echo = "HelloUSB";
                      st.phase = "echo2";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("echo1 timeout");
                  break;
                }
                case "echo2":
                  try {
                    mcu.usbInjectOut(1, WORLD);
                  } catch {
                    fail("bulk inject");
                    break;
                  }
                  st.phase = "takeEcho2";
                  st.waits = 0;
                  break;
                case "takeEcho2": {
                  const r = takeIn(1);
                  if (r === "STALL") fail("STALL on EP1");
                  else if (Array.isArray(r)) {
                    if (!eq(r, WORLD)) fail("echo2 mismatch");
                    else {
                      st.rx = Number(st.rx || 0) + 8;
                      st.echo = "HelloUSB World!!!";
                      say("USB_ECHO:PASS HelloUSB World!!!");
                      st.phase = "waitDone";
                      st.waits = 0;
                    }
                  } else if (bump()) fail("echo2 timeout");
                  break;
                }
                case "waitDone":
                  if (uart.includes("USB done")) {
                    say("USB_HOST:PASS");
                    st.phase = "done";
                  } else if (bump()) fail("no USB done");
                  break;
                default:
                  break;
              }
              if (st.phase === beforePhase || st.phase === "dead" || justOut) break;
            }
            report(uart.includes("USB enum done") ? "enumerated" : st.phase === "init" || st.phase === "waitRst" ? "init" : "reset");
          }
        } catch {
        }
        try {
          const cell = String(self2.f4Cell || "");
          const sink = cell === "dcmi" || cell === "qspi" || cell === "fsmc" ? self2.f4Sink("ltdc") : null;
          const say = (line) => {
            try {
              const tag = line + "\n";
              for (let i = 0; i < tag.length; i++) {
                try {
                  self2.emitTxByte(tag.charCodeAt(i), "f4cell");
                } catch {
                  break;
                }
              }
            } catch {
            }
          };
          if (sink && cell === "dcmi" && !self2.f4Dcmi) {
            self2.f4Dcmi = true;
            const pat = f4DcmiPattern();
            const px = new Array(16);
            for (let i = 0; i < 16; i++) {
              const g = pat[i] & 255;
              px[i] = (g << 16 | g << 8 | g) >>> 0;
            }
            try {
              sink.onRgbFrame?.(4, 4, px);
            } catch {
            }
            say("DCMI_SRC:PASS 4x4");
          }
          if (sink && cell === "qspi" && !self2.f4Qspi) {
            let live = false;
            try {
              live = !!self2.mcu?.qspiMmapLive?.();
            } catch {
              live = false;
            }
            if (live) {
              const img = f4QspiImage();
              let ok = true;
              const px = new Array(32 * 16);
              for (let w = 0; w < 256; w++) {
                let got = 0;
                try {
                  got = Number(self2.mcu.qspiMmapRead(w * 4)) >>> 0;
                } catch {
                  ok = false;
                  break;
                }
                const exp = (img[w * 4] | img[w * 4 + 1] << 8 | img[w * 4 + 2] << 16 | img[w * 4 + 3] << 24) >>> 0;
                if (got !== exp) {
                  ok = false;
                  break;
                }
                px[w * 2] = f4Rgb565ToPacked(img[w * 4], img[w * 4 + 1]);
                px[w * 2 + 1] = f4Rgb565ToPacked(img[w * 4 + 2], img[w * 4 + 3]);
              }
              if (ok) {
                self2.f4Qspi = true;
                try {
                  sink.onRgbFrame?.(32, 16, px);
                } catch {
                }
                say("QSPI_MMAP:PASS 256");
              } else {
                say("QSPI_MMAP:FAIL");
                self2.f4Qspi = true;
              }
            }
          }
          if (sink && cell === "fsmc") {
            const fst = self2.f4Fsmc;
            if (fst && fst.pixels && fst.pixels.length >= 64 && !fst.pushed) {
              fst.pushed = true;
              const px = new Array(64);
              for (let i = 0; i < 64; i++) {
                const v = Number(fst.pixels[i]) & 65535;
                px[i] = f4Rgb565ToPacked(v & 255, v >> 8 & 255);
              }
              try {
                sink.onRgbFrame?.(8, 8, px);
              } catch {
              }
              say("FSMC_PX:64");
            }
          }
          if (!self2.f4SaiDone) {
            const acc = self2.f4SaiAcc = self2.f4SaiAcc || [];
            if (acc.length < 16) {
              const saiTick = (Number(self2.f4SaiTick) || 0) + 1;
              self2.f4SaiTick = saiTick;
              if (saiTick % 4 === 1) {
                try {
                  const samples = self2.mcu?.takeSpeakerSamples?.() || [];
                  for (let i = 0; i < samples.length && acc.length < 16; i++) {
                    acc.push(Math.round(Number(samples[i]) * 32768));
                  }
                } catch {
                }
              }
            }
            if (acc.length >= 16) {
              self2.f4SaiDone = true;
              let sum = 0;
              for (let i = 0; i < 16; i++) sum += acc[i];
              say("SAI_CAP:16:" + sum);
            }
          }
        } catch {
        }
        try {
          const mcuS = self2.mcu;
          const say = (line) => {
            try {
              const tag = line + "\n";
              for (let i = 0; i < tag.length; i++) {
                try {
                  self2.emitTxByte(tag.charCodeAt(i), "uart0");
                } catch {
                  break;
                }
              }
            } catch {
            }
          };
          try {
            if (mcuS && !self2.f4SysWired) {
              self2.f4SysWired = true;
              try {
                mcuS.onDmaTc = (c, s) => {
                  try {
                    say("F4DMA_TC:" + c + ":" + s);
                  } catch {
                  }
                };
              } catch {
              }
              try {
                mcuS.onWdogReset = (w) => {
                  try {
                    say("F4WDOG_RST:" + w);
                  } catch {
                  }
                };
              } catch {
              }
              try {
                mcuS.onRtcAlarm = (a) => {
                  try {
                    say("F4RTC_ALARM:" + a);
                  } catch {
                  }
                };
              } catch {
              }
              try {
                mcuS.onExtiEdge = (l) => {
                  try {
                    say("F4EXTI_EDGE:" + l);
                  } catch {
                  }
                };
              } catch {
              }
              try {
                mcuS.onItmByte = (p, b) => {
                  try {
                    self2.emitTxByte(Number(b) & 255, "uart0");
                  } catch {
                  }
                };
              } catch {
              }
            }
          } catch {
          }
          try {
            const dc = Number(self2.f4DrainCount) || 0;
            if (dc === 1 || dc % 8 === 0) {
              const pm = mcuS && typeof mcuS.pwrMode === "function" ? Number(mcuS.pwrMode()) : -1;
              if (pm >= 0 && pm !== Number(self2.f4PwrLast ?? 0)) {
                self2.f4PwrLast = pm;
                say("F4PWR_MODE:" + pm);
              }
            }
          } catch {
          }
        } catch {
        }
        if (!txQueue.length) return [];
        return txQueue.splice(0, Math.min(txQueue.length, 1024));
      },
      injectUartByte(value) {
        const ch = String.fromCharCode(value & 255);
        try {
          if (f4SerialUsart(self2.chip) === 2) self2.mcu?.usart2?.send?.(ch);
          else self2.mcu?.usart1?.send?.(ch);
        } catch {
        }
      },
      getPc() {
        try {
          return Number(self2.mcu?.getPc?.()) || 0;
        } catch {
          return 0;
        }
      },
      // Input injection for the base bidirectional poll. Package API:
      // gpio.pin(bank, n).setInput(bool) (index.d.ts).
      setGpioInput(pinId, high) {
        try {
          const raw = String(pinId || "").toUpperCase();
          const m = raw.match(/^P?([A-K])(\d{1,2})$/);
          if (!m) return;
          self2.mcu?.gpio?.pin?.(m[1], Number(m[2]))?.setInput?.(!!high);
          try {
            const emu = self2.mcu?._emu;
            if (emu && typeof emu.periphRead === "function" && typeof emu.periphWrite === "function") {
              const idrAddr = 1073872912 + (m[1].charCodeAt(0) - 65) * 1024;
              const n = Number(m[2]);
              const cur = emu.periphRead(idrAddr, 4) >>> 0;
              const mask = 1 << n >>> 0;
              const next = high ? (cur | mask) >>> 0 : (cur & ~mask) >>> 0;
              if (next !== cur) emu.periphWrite(idrAddr, 4, next);
            }
          } catch {
          }
        } catch {
        }
      },
      readAnalog(_ref) {
        return NaN;
      },
      close() {
        try {
          gpioUnsubs.forEach((u) => {
            try {
              u();
            } catch {
            }
          });
        } catch {
        }
        try {
          self2.stopF4NetLink();
        } catch {
        }
        try {
          self2.mcu?.close?.();
        } catch {
        }
        self2.mcu = null;
      },
      resetEngine() {
        try {
          self2.mcu?.reset?.();
        } catch {
        }
      }
    };
  }
  /** Start the unified-gateway Ethernet link (post-create, pre-step).
   * Requires the facade ethInject + an ETH-capable chip. Link up is
   * driven so BMSR/PHYSTS report carrier (silicon: external PHY). */
  startF4NetLink() {
    if (this.netLink || !this.mcu) return;
    try {
      if (!this.f4EthCapable) return;
      if (typeof this.mcu?.ethInject !== "function") return;
      try {
        if (typeof this.mcu?.ethSetLink === "function") this.mcu.ethSetLink(true);
      } catch {
      }
      const room = this.netSessionId || String(this.boardId || "f4");
      const battrs = this.compAttrById?.get?.(this.boardId) || {};
      const isPrivate = String(battrs?.privateGateway || "") === "true";
      const gwUrl = resolveGatewayUrl(battrs?.gatewayUrl, isPrivate, this.netGatewayUrl || GATEWAY_DEFAULT_URL);
      const link = new GatewayLink(gwUrl, room, {
        onFrame: (frame) => {
          try {
            const cpy = frame.slice();
            this.netRx.push(cpy);
            if (this.netRx.length > 256) this.netRx.shift();
          } catch {
          }
        },
        onStatus: (s) => {
          try {
            this.netUp = !!s.up;
            if (s.ip) this.netIp = s.ip;
            const txBytes = s.txBytes || 0;
            const rxBytes = s.rxBytes || 0;
            const key = `${this.netUp ? "1" : "0"}|${this.netIp}|${txBytes}|${rxBytes}`;
            if (key === this.netLastPublished) return;
            this.netLastPublished = key;
            const inst = this.instances.get(this.boardId);
            try {
              inst?.setState?.({ netUp: this.netUp, netIp: this.netIp, txBytes, rxBytes });
            } catch {
            }
            try {
              self.postMessage?.({
                type: "NET_STATUS",
                boardId: this.boardId,
                status: {
                  up: this.netUp,
                  ip: this.netIp,
                  room: s.room || "",
                  txBytes,
                  rxBytes,
                  txPackets: s.txPackets || 0,
                  rxPackets: s.rxPackets || 0
                }
              });
            } catch {
            }
          } catch {
          }
        }
      });
      this.netLink = link;
      link.open();
    } catch {
    }
  }
  publishNetStatus() {
    try {
      const st = this.netLink?.getStats();
      const txBytes = st?.txBytes || 0;
      const rxBytes = st?.rxBytes || 0;
      const key = `${this.netUp ? "1" : "0"}|${this.netIp}|${txBytes}|${rxBytes}`;
      if (key === this.netLastPublished) return;
      this.netLastPublished = key;
      const inst = this.instances.get(this.boardId);
      try {
        inst?.setState?.({ netUp: this.netUp, netIp: this.netIp, txBytes, rxBytes });
      } catch {
      }
      try {
        self.postMessage?.({
          type: "NET_STATUS",
          boardId: this.boardId,
          status: {
            up: this.netUp,
            ip: this.netIp,
            room: st?.room || "",
            txBytes,
            rxBytes,
            txPackets: st?.txPackets || 0,
            rxPackets: st?.rxPackets || 0
          }
        });
      } catch {
      }
    } catch {
    }
  }
  exportPcap() {
    return this.netLink ? this.netLink.exportPcap() : null;
  }
  /** Per-drain pump: TX queue → gateway, queued RX → ethInject (≤8). */
  pumpF4NetLink() {
    const link = this.netLink;
    const mcu = this.mcu;
    if (!link || !mcu) return;
    try {
      if (link.isOpen && this.netTx.length > 0) {
        const batch = this.netTx.splice(0, this.netTx.length);
        for (const f of batch) {
          try {
            link.send(f);
          } catch {
          }
        }
      }
      if (this.netRx.length > 0 && typeof mcu?.ethInject === "function") {
        const batch = this.netRx.splice(0, Math.min(8, this.netRx.length));
        for (const f of batch) {
          try {
            mcu.ethInject(f);
          } catch {
          }
        }
      }
      this.publishNetStatus();
    } catch {
    }
  }
  /** Tear down the Ethernet link (close). */
  stopF4NetLink() {
    try {
      this.netLink?.close();
    } catch {
    }
    this.netLink = null;
    this.netTx = [];
    this.netRx = [];
    try {
      if (typeof this.mcu?.ethSetLink === "function") this.mcu.ethSetLink(false);
    } catch {
    }
  }
  hookGpio(unsubs) {
    if (!this.mcu?.gpio) return;
    const banks = ["A", "B", "C", "D", "E"];
    const led = f4LedFor(this.chip);
    for (const bank of banks) {
      for (let pin = 0; pin < 16; pin++) {
        try {
          const h = this.mcu.gpio.pin(bank, pin);
          const u = h.on("change", (high) => {
            this.publishGpio(`P${bank}${pin}`, !!high);
            if (bank === led.bank && pin === led.pin) {
              try {
                this.instances.get(this.boardId)?.setState?.({ builtInLed: !!high });
              } catch {
              }
            }
          });
          if (typeof u === "function") unsubs.push(u);
          try {
            this.publishGpio(`P${bank}${pin}`, !!h.read());
          } catch {
          }
        } catch {
        }
      }
    }
    if (led.bank === "G") {
      try {
        const h = this.mcu.gpio.pin("G", 13);
        const u = h.on("change", (high) => {
          this.publishGpio("PG13", !!high);
          try {
            this.instances.get(this.boardId)?.setState?.({ builtInLed: !!high });
          } catch {
          }
        });
        if (typeof u === "function") unsubs.push(u);
      } catch {
      }
    }
  }
  publishGpio(pinId, isHigh, analogV, stampOverride) {
    try {
      this.f4MeasurePwmEdge(pinId, !!isHigh, Number.isFinite(stampOverride) ? Math.floor(stampOverride) : Math.floor(Number(this.simCycleCount) || 0));
    } catch {
    }
    super.publishGpio(pinId, isHigh, analogV, stampOverride);
  }
  f4MeasurePwmEdge(pinId, isHigh, stamp) {
    if (!Number.isFinite(stamp)) return;
    let e = this.f4PwmEdges.get(pinId);
    if (!e) {
      e = { level: isHigh, lastRise: -1, lastFall: -1, pulses: [], periods: [] };
      this.f4PwmEdges.set(pinId, e);
      return;
    }
    if (e.level === isHigh) return;
    e.level = isHigh;
    if (isHigh) {
      if (e.lastRise >= 0) {
        const period = stamp - e.lastRise;
        if (period > 0) {
          e.periods.push(period);
          if (e.periods.length > 8) e.periods.shift();
        }
        if (e.lastFall > e.lastRise) {
          const pulse = e.lastFall - e.lastRise;
          if (pulse > 0) {
            e.pulses.push(pulse);
            if (e.pulses.length > 8) e.pulses.shift();
          }
        }
      }
      e.lastRise = stamp;
    } else {
      if (e.lastRise >= 0 && stamp > e.lastRise) {
        e.pulses.push(stamp - e.lastRise);
        if (e.pulses.length > 8) e.pulses.shift();
      }
      e.lastFall = stamp;
    }
    if (e.pulses.length < 2 || e.periods.length < 2) return;
    const perUs = Math.max(1, Number(this.cyclesPerMicrosecond()) || 168);
    const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const periodUs = avg(e.periods) / perUs;
    const pulseUs = avg(e.pulses) / perUs;
    if (!(periodUs > 1) || !(pulseUs >= 1) || pulseUs >= periodUs) return;
    const frequencyHz = 1e6 / periodUs;
    if (!(frequencyHz > 0) || frequencyHz > 1e6) return;
    const dutyCycle = pulseUs / periodUs;
    for (const ep of this.getProtocolEndpointsForPin(pinId)) {
      try {
        const inst = ep.inst;
        if (typeof inst?.onPWM !== "function" || typeof inst?.getPWMPinNames !== "function") continue;
        const names = inst.getPWMPinNames().map((n) => String(n).toUpperCase());
        if (!names.includes(String(ep.pinId).toUpperCase())) continue;
        inst.onPWM(ep.pinId, { frequencyHz, dutyCycle, pulseUs, periodUs, widthExact: true, cycles: stamp });
      } catch {
      }
    }
  }
  /** TIM3-tap extension: feed PWMProtocol-class endpoints wired to a
   *  TIM3_CH1 board pin (PA6) from the engine buzzer tap's freq/duty
   *  (pulseUs derived duty×period — the tap reports the modeled timer
   *  regs, so this is measured, not synthesized). */
  f4FeedTapPwm(duty, freqTrue) {
    try {
      if (!(duty > 0) || !(freqTrue > 0)) return;
      const periodUs = 1e6 / freqTrue;
      const pulseUs = duty * periodUs;
      if (!(pulseUs >= 1)) return;
      for (const pinId of ["PA6"]) {
        for (const ep of this.getProtocolEndpointsForPin(pinId)) {
          try {
            const inst = ep.inst;
            if (typeof inst?.onPWM !== "function" || typeof inst?.getPWMPinNames !== "function") continue;
            const names = inst.getPWMPinNames().map((n) => String(n).toUpperCase());
            if (!names.includes(String(ep.pinId).toUpperCase())) continue;
            inst.onPWM(ep.pinId, { frequencyHz: freqTrue, dutyCycle: duty, pulseUs, periodUs, widthExact: true });
          } catch {
          }
        }
      }
    } catch {
    }
  }
  budgetForDelta(deltaMs) {
    const now = performance.now();
    const sim = Number(this.getSimulatedTimeMs()) || 0;
    const instrPerGuestMs = Math.max(1, Number(this.cyclesPerMicrosecond()) || 168) * 1e3;
    const speed = Math.max(0.05, Number(this.speed) || 1);
    if (!this.paceWallAnchor) {
      this.paceWallAnchor = now;
      this.paceSimAnchor = sim;
    }
    const wallMs = Math.max(0, now - this.paceWallAnchor);
    let errMs = wallMs * speed - Math.max(0, sim - this.paceSimAnchor);
    if (errMs > 5e3) {
      this.paceWallAnchor = now;
      this.paceSimAnchor = sim;
      errMs = 0;
    }
    const steady = Math.max(0, deltaMs) * 5e5 * speed;
    const correction = errMs * instrPerGuestMs * 0.1;
    return Math.floor(Math.max(0, steady + correction));
  }
  tickIntervalMs() {
    return 2;
  }
  paceLeadCapMs() {
    return 300;
  }
  maxBudgetPerTick() {
    return 6e7;
  }
}

//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInN0bTMyZjQtcnVubmVyLnRzIl0sInNvdXJjZXNDb250ZW50IjpbIi8qKlxuICogc3RtMzJmNC1ydW5uZXIudHMg4oCUIFNUTTMyRjQwNyBEaXNjb3ZlcnkgQm9hcmRSdW5uZXIgb3ZlciBzdG0zMmY0LWVtdUAxLjUuMC5cbiAqXG4gKiBFbmdpbmU6IGBTVE0zMkY0YCBmYWNhZGUgdmlhIHRoZSBwYWNrYWdlIGVudHJ5IChgaW5kZXgubWpzYCwgd2hpY2ggaW5qZWN0c1xuICogU1ZEICsgV0FTTSBiaW5kaW5ncyDigJQgZGlyZWN0IGBzaXRlL3N0bTMyZjQuanNgIGltcG9ydCB0aHJvd3MpLiBPbmUgaW5zdGFuY2VcbiAqIHBlciBib2FyZCBydW5uZXIgKHZlcmlmaWVkIGlzb2xhdGVkKS5cbiAqXG4gKiBGaXJtd2FyZSBjb250cmFjdCAoYm9hcmRIZXhNYXAgY2FycmllcyBgY29tcGlsZWQuaGV4YCk6XG4gKiAgIEFyZHVpbm8gYC5iaW5gIOKGkiBiYWNrZW5kIGBiaW5gIGFydGlmYWN0ID0gYDxza2V0Y2g+Lmluby5iaW5gIChyYXcgYXBwXG4gKiAgIGltYWdlKSwgcmF3IGJhc2U2NCDihpIgZnJvbUJpbi4gVmVyaWZpZWQgbGl2ZSAyMDI2LTEwLTAzIG9uIEFMTCBGNCBib2FyZHNcbiAqICAgKERpc2NvIEY0MDdWRyArIEY0MDEgKyBGNDI5IHNlcmlhbCBuZWVkbGVzIGdyZWVuKTogdWFydEFkZHIgcGVyIGJvYXJkXG4gKiAgIChEaXNjbyBVU0FSVDIgMHg0MDAwNDQwMCwgb3RoZXJzIFVTQVJUMSkgKyBlbmFibGVfaXJxczp0cnVlLCBtYXRjaGluZ1xuICogICB0aGUgcGFja2FnZSdzIG93biBzaXRlL3Rlc3RfYXJkdWlub19ib2FyZHMubWpzIGhhcm5lc3MuXG4gKiBgY2hpcGAgb3B0aW9uIHNlbGVjdHMgdGhlIEY0MDEvRjQxMS9GNDA3L0Y0MDdWRS9GNDI5IHRhYmxlIChkZWZhdWx0XG4gKiAgIHN0bTMyZjQwNyBEaXNjb3Zlcnk7IGJvYXJkIFRZUEUgaW1wbGllcyB0aGUgY2hpcCB3aGVuIHRoZSBvcHQgaXMgYWJzZW50KS5cbiAqICAgUGVyLWNoaXAgTEVEcyBmb2xsb3cgdGhlIHBhY2thZ2UgQk9BUkRfTEVEIG1hcCAoNDAxLzQxMeKGklBDMTMsXG4gKiAgIDQwN+KGklBEMTIsIDQwN3Zl4oaSUEE2LCA0MjnihpJQRzEzKTsgcGVyLWNoaXAgU1ZEIGlzIGZldGNoZWQgZnJvbVxuICogICBwdWJsaWMvdmVuZG9yICh2ZW5kb3JlZCB0aGlzIGNoYW5nZSkuXG4gKlxuICogVUFSVDogVFggY2FwdHVyZSBpcyBHTE9CQUwgaW4gdGhlIHBhY2thZ2UgKGdldF91YXJ0X291dHB1dCDihpIgdXNhcnQxLl9lbWl0XG4gKiByZWdhcmRsZXNzIG9mIHBvcnQg4oCUIHZlcmlmaWVkOiB1c2FydDIub25EYXRhIG5ldmVyIGZpcmVzLCB1c2FydDEub25EYXRhXG4gKiBjYXJyaWVzIERpc2NvIFVTQVJUMiBieXRlcykuIFJYIGluamVjdCB0YXJnZXRzIHRoZSBib2FyZCdzIG93biBwb3J0XG4gKiAodXNhcnQyLnNlbmQgb24gRGlzY28gRjQwNywgdXNhcnQxLnNlbmQgZWxzZXdoZXJlKSB2aWEgdWFydF9hZGRyLlxuICogR1BJTzogYGdwaW8ucGluKClgLlxuICovXG5pbXBvcnQgeyBBcm1SdW5uZXJCYXNlLCBpbXBvcnRFbmdpbmUgfSBmcm9tICcuL2FybS1ydW5uZXItYmFzZS50cyc7XG5pbXBvcnQgeyBBVlJSdW5uZXJPcHRpb25zIH0gZnJvbSAnLi4vcmVnaXN0cmllcy9jb21wb25lbnQtcmVnaXN0cnkudHMnO1xuaW1wb3J0IHsgR2F0ZXdheUxpbmssIEdBVEVXQVlfREVGQVVMVF9VUkwsIHJlc29sdmVHYXRld2F5VXJsIH0gZnJvbSAnLi4vbmV0L2dhdGV3YXktbGluay50cyc7XG5pbXBvcnQge1xuICBjb2xsZWN0STJDU2xhdmVBZGRyZXNzZXMsXG4gIGNyZWF0ZUkyQ0JyaWRnZSxcbiAgY3JlYXRlU1BJQnJpZGdlLFxuICBsZXZlbFBhc3NpdmVOZXRzLFxuICB0eXBlIEkyQ0JyaWRnZSxcbiAgdHlwZSBTUElCcmlkZ2UsXG59IGZyb20gJy4uL2J1cy1icmlkZ2UudHMnO1xuXG4vLyBGNCBVQVJUIG1hcCAocGFja2FnZSBkb2NzL2JvYXJkcy8qLm1kICsgc2l0ZS90ZXN0X2FyZHVpbm9fYm9hcmRzLm1qcyk6XG4vLyBBcmR1aW5vIGBTZXJpYWxgIGZvbGxvd3MgdGhlIGNvcmUgdmFyaWFudCBmaWxlcyBwZXIgYm9hcmQg4oCUXG4vLyAgIEJsYWNrUGlsbCBGNDAxL0Y0MTEgKyBCbGFjayBGNDA3VkUvWkUgKyBGNDI5LURpc2NvIOKGkiBVU0FSVDEgKFBBOS9QQTEwKVxuLy8gICBOdWNsZW8gRjQwMVJFL0Y0MTFSRSArIERpc2NvIEY0MDdWRyAgICAgICAgICAgICAgICAg4oaSIFVTQVJUMiAoUEEyL1BBMylcbi8vIFRYIGNhcHR1cmUgaXMgR0xPQkFMIChnZXRfdWFydF9vdXRwdXQg4oaSIHVzYXJ0MS5fZW1pdCwgcGFja2FnZSBtb2RlbFxuLy8gbGltaXQpLCBzbyB0aGUgbW9uaXRvciBob29rIHN0YXlzIHVzYXJ0MS5vbkRhdGEgb24gQUxMIGJvYXJkczsgUlggaW5qZWN0XG4vLyBtdXN0IHRhcmdldCB0aGUgYm9hcmQncyBvd24gVVNBUlQgYmFzZSAodXNhcnQyLnNlbmQgb24gRGlzY28sIGVsc2Vcbi8vIHVzYXJ0MS5zZW5kKS4gVVNBUlQgYmFzZXMgYXJlIFNWRC12ZXJpZmllZCBpbiB0aGUgcGFja2FnZS5cbmNvbnN0IEY0X1VBUlRfVFggPSBbJ1BBOScsICdBOScsICdUWCcsICdUWDAnLCAnVFgxJ107XG5jb25zdCBGNF9VQVJUX1JYID0gWydQQTEwJywgJ0ExMCcsICdSWCcsICdSWDAnLCAnUlgxJ107XG5jb25zdCBGNF9VQVJUMl9UWCA9IFsnUEEyJywgJ0EyJywgJ1RYMiddO1xuY29uc3QgRjRfVUFSVDJfUlggPSBbJ1BBMycsICdBMycsICdSWDInXTtcblxuLy8gQm9hcmQgTEVEIG1hcCAocGFja2FnZSBzaXRlL2JvYXJkcy5qcyBCT0FSRF9MRUQg4oCUIG1hdGNoZXMgZW11bGF0b3Igc2hlbGxzKTpcbi8vICAgc3RtMzJmNDAxL3N0bTMyZjQxMSDihpIgUEMxMywgc3RtMzJmNDA3IOKGkiBQRDEyLCBzdG0zMmY0MDd2ZSDihpIgUEE2LFxuLy8gICBzdG0zMmY0Mjkg4oaSIFBHMTMuXG5mdW5jdGlvbiBmNFNlcmlhbFVzYXJ0KGNoaXA6IHN0cmluZyk6IDEgfCAyIHtcbiAgICAvLyBPbmx5IHRoZSBwbGFpbi1EaXNjb3ZlcnkgRjQwNyBidWlsZCB1c2VzIFVTQVJUMjsgZXZlcnkgb3RoZXIgRjRcbiAgICAvLyBib2FyZCAoRjQwMS9GNDExL0Y0MDdWRS9GNDI5KSB1c2VzIFVTQVJUMS5cbiAgICByZXR1cm4gU3RyaW5nKGNoaXAgfHwgJycpLnRvTG93ZXJDYXNlKCkgPT09ICdzdG0zMmY0MDcnID8gMiA6IDE7XG59XG5cbmZ1bmN0aW9uIGY0TGVkRm9yKGNoaXA6IHN0cmluZyk6IHsgYmFuazogc3RyaW5nOyBwaW46IG51bWJlciB9IHtcbiAgICBjb25zdCBjID0gU3RyaW5nKGNoaXAgfHwgJycpLnRvTG93ZXJDYXNlKCk7XG4gICAgaWYgKGMuaW5jbHVkZXMoJzQyOScpKSByZXR1cm4geyBiYW5rOiAnRycsIHBpbjogMTMgfTtcbiAgICBpZiAoYy5pbmNsdWRlcygnNDA3dmUnKSB8fCBjLmluY2x1ZGVzKCc0MDd6ZScpKSByZXR1cm4geyBiYW5rOiAnQScsIHBpbjogNiB9O1xuICAgIGlmIChjLmluY2x1ZGVzKCc0MDEnKSB8fCBjLmluY2x1ZGVzKCc0MTEnKSkgcmV0dXJuIHsgYmFuazogJ0MnLCBwaW46IDEzIH07XG4gICAgcmV0dXJuIHsgYmFuazogJ0QnLCBwaW46IDEyIH07XG59XG5cbi8vIEJvYXJkIHR5cGUg4oaSIHBhY2thZ2UgY2hpcCBrZXkgKGV4cGxpY2l0IGBjaGlwYCBvcHQvYXR0ciBhbHdheXMgd2lucykuXG4vLyBNYXRjaGVzIHRoZSA0IG5ldyBlbXVsYXRvciBzaGVsbHMgKyBsZWdhY3kgb3Blbmh3LXN0bTMyZjQgKEY0MDcgZGVmYXVsdCkuXG5mdW5jdGlvbiBmNENoaXBGb3JUeXBlKGJvYXJkVHlwZTogc3RyaW5nKTogc3RyaW5nIHtcbiAgICBjb25zdCB0ID0gU3RyaW5nKGJvYXJkVHlwZSB8fCAnJykudG9Mb3dlckNhc2UoKTtcbiAgICBpZiAodC5pbmNsdWRlcygnNDI5JykpIHJldHVybiAnc3RtMzJmNDI5JztcbiAgICBpZiAodC5pbmNsdWRlcygnNDA3dmUnKSB8fCB0LmluY2x1ZGVzKCc0MDd6ZScpIHx8IHQuaW5jbHVkZXMoJ2Y0MDd2ZScpKSByZXR1cm4gJ3N0bTMyZjQwN3ZlJztcbiAgICBpZiAodC5pbmNsdWRlcygnNDAxJykpIHJldHVybiAnc3RtMzJmNDAxJztcbiAgICBpZiAodC5pbmNsdWRlcygnNDExJykpIHJldHVybiAnc3RtMzJmNDExJztcbiAgICBpZiAodC5pbmNsdWRlcygnNDA3JykpIHJldHVybiAnc3RtMzJmNDA3JztcbiAgICByZXR1cm4gJ3N0bTMyZjQwNyc7XG59XG5cbi8vIFBhY2thZ2UgU1ZEIGFzc2V0IHBlciBjaGlwICh2ZW5kb3JlZCB1bmRlciBwdWJsaWMvdmVuZG9yICsgcHVibGljIHJvb3QpLlxuZnVuY3Rpb24gZjRTdmRGb3IoY2hpcDogc3RyaW5nKTogc3RyaW5nIHtcbiAgICBjb25zdCBjID0gU3RyaW5nKGNoaXAgfHwgJycpLnRvTG93ZXJDYXNlKCk7XG4gICAgaWYgKGMuaW5jbHVkZXMoJzQwMScpKSByZXR1cm4gJ3N0bTMyZjQwMS5zdmQnO1xuICAgIGlmIChjLmluY2x1ZGVzKCc0MTEnKSkgcmV0dXJuICdzdG0zMmY0MTEuc3ZkJztcbiAgICBpZiAoYy5pbmNsdWRlcygnNDI5JykpIHJldHVybiAnc3RtMzJmNDI5LnN2ZCc7XG4gICAgcmV0dXJuICdzdG0zMmY0MDcuc3ZkJzsgLy8gZjQwNyArIGY0MDd2ZSBzaGFyZSB0aGUgRjQwNyBTVkRcbn1cblxuLy8gRENNSSBjZWxsIHBhdHRlcm46IDR4NCBncmF5c2NhbGUgYnl0ZXMgMHgxMC4uMHgxRiAoYWxsIG5vbnplcm8gc29cbi8vIGV2ZXJ5IHBpeGVsIGxpZ2h0cyB0aGUgc2luazsgc3VtIDB4MTc4IGlzIHRoZSBndWVzdC1zaWRlIG5lZWRsZSkuXG5mdW5jdGlvbiBmNERjbWlQYXR0ZXJuKCk6IFVpbnQ4QXJyYXkge1xuICAgIGNvbnN0IG91dCA9IG5ldyBVaW50OEFycmF5KDE2KTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IDE2OyBpKyspIG91dFtpXSA9IDB4MTAgKyBpO1xuICAgIHJldHVybiBvdXQ7XG59XG5cbi8vIFFTUEkgY2VsbCBpbWFnZTogMzJ4MTYgUkdCNTY1IGdyYWRpZW50LCBSNT14LCBHNj15KjQsIEI1PXgreS5cbi8vIFJlZ2VuZXJhdGVkIGlkZW50aWNhbGx5IGZvciBiaW5kICsgdmVyaWZ5ICsgc2luayBwdXNoLlxuZnVuY3Rpb24gZjRRc3BpSW1hZ2UoKTogVWludDhBcnJheSB7XG4gICAgY29uc3QgVyA9IDMyLCBIID0gMTY7XG4gICAgY29uc3Qgb3V0ID0gbmV3IFVpbnQ4QXJyYXkoVyAqIEggKiAyKTtcbiAgICBmb3IgKGxldCB5ID0gMDsgeSA8IEg7IHkrKykge1xuICAgICAgICBmb3IgKGxldCB4ID0gMDsgeCA8IFc7IHgrKykge1xuICAgICAgICAgICAgY29uc3QgdiA9ICgoKHggJiAweDFmKSA8PCAxMSkgfCAoKCh5ICogNCkgJiAweDNmKSA8PCA1KSB8ICgoeCArIHkpICYgMHgxZikpICYgMHhmZmZmO1xuICAgICAgICAgICAgb3V0Wyh5ICogVyArIHgpICogMl0gPSB2ICYgMHhmZjtcbiAgICAgICAgICAgIG91dFsoeSAqIFcgKyB4KSAqIDIgKyAxXSA9ICh2ID4+IDgpICYgMHhmZjtcbiAgICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gb3V0O1xufVxuXG5mdW5jdGlvbiBmNFJnYjU2NVRvUGFja2VkKGxvOiBudW1iZXIsIGhpOiBudW1iZXIpOiBudW1iZXIge1xuICAgIGNvbnN0IHYgPSAoKGxvICYgMHhmZikgfCAoKGhpICYgMHhmZikgPDwgOCkpICYgMHhmZmZmO1xuICAgIGNvbnN0IHI1ID0gKHYgPj4gMTEpICYgMHgxZiwgZzYgPSAodiA+PiA1KSAmIDB4M2YsIGI1ID0gdiAmIDB4MWY7XG4gICAgcmV0dXJuICgoKChyNSA8PCAzKSB8IChyNSA+PiAyKSkgPDwgMTYpIHwgKCgoZzYgPDwgMikgfCAoZzYgPj4gNCkpIDw8IDgpIHwgKChiNSA8PCAzKSB8IChiNSA+PiAyKSkpID4+PiAwO1xufVxuXG5mdW5jdGlvbiBiNjRUb1U4KGI2NDogc3RyaW5nKTogVWludDhBcnJheSB7XG4gICAgY29uc3QgYmluID0gYXRvYihiNjQpO1xuICAgIGNvbnN0IG91dCA9IG5ldyBVaW50OEFycmF5KGJpbi5sZW5ndGgpO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgYmluLmxlbmd0aDsgaSsrKSBvdXRbaV0gPSBiaW4uY2hhckNvZGVBdChpKTtcbiAgICByZXR1cm4gb3V0O1xufVxuXG5leHBvcnQgY2xhc3MgU3RtMzJmNFJ1bm5lciBleHRlbmRzIEFybVJ1bm5lckJhc2Uge1xuICAgIC8vIFVBUlQgcGluIGNhbmRpZGF0ZXMgZGVwZW5kIG9uIHRoZSBib2FyZCdzIFNlcmlhbCBVU0FSVDogRGlzY28gRjQwN1xuICAgIC8vIHdpcmVzIFBBMi9QQTMgKFVTQVJUMikgYXMgdGhlIG1vbml0b3IgcGFpciwgYWxsIG90aGVyIEY0IGJvYXJkcyB1c2VcbiAgICAvLyBQQTkvUEExMCAoVVNBUlQxKS4gU2V0IHBlciBpbnN0YW5jZSBpbiB0aGUgY29uc3RydWN0b3IgYmVsb3cuXG4gICAgcHJvdGVjdGVkIHVhcnRUeFBpbnM6IHN0cmluZ1tdID0gRjRfVUFSVF9UWDtcbiAgICBwcm90ZWN0ZWQgdWFydFJ4UGluczogc3RyaW5nW10gPSBGNF9VQVJUX1JYO1xuICAgIHByb3RlY3RlZCBlbmdpbmUgPSB0aGlzLm1ha2VFbmdpbmUoKTtcbiAgICBwcml2YXRlIG1jdTogYW55ID0gbnVsbDtcbiAgICBwcml2YXRlIGNoaXAgPSAnc3RtMzJmNDA3JztcbiAgICAvLyBVbmlmaWVkLWdhdGV3YXkgRXRoZXJuZXQgc3RhdGUgKEY0MDcvRjQyOSk6IFRYIGZyYW1lcyB0YXBwZWQgYXRcbiAgICAvLyBjcmVhdGUtdGltZSBvblR4IHF1ZXVlIGhlcmU7IFJYIGZyYW1lcyBmcm9tIHRoZSBsaW5rIHF1ZXVlIGZvclxuICAgIC8vIHBlci1kcmFpbiBldGhJbmplY3QuIFRlYXJkb3duIHJpZGVzIGNsb3NlKCkuXG4gICAgcHJpdmF0ZSBuZXRTZXNzaW9uSWQgPSAnJztcbiAgICBwcml2YXRlIG5ldEdhdGV3YXlVcmwgPSAnJztcbiAgICBwcml2YXRlIG5ldExpbms6IEdhdGV3YXlMaW5rIHwgbnVsbCA9IG51bGw7XG4gICAgcHJpdmF0ZSBuZXRUeDogVWludDhBcnJheVtdID0gW107XG4gICAgcHJpdmF0ZSBuZXRSeDogVWludDhBcnJheVtdID0gW107XG4gICAgcHJpdmF0ZSBuZXRJcCA9ICcnO1xuICAgIHByaXZhdGUgbmV0VXAgPSBmYWxzZTtcbiAgICBwcml2YXRlIG5ldExhc3RQdWJsaXNoZWQgPSAnJztcbiAgICBwcml2YXRlIGNvbXBBdHRyQnlJZDogTWFwPHN0cmluZywgYW55PiA9IG5ldyBNYXAoKTtcblxuICAgIC8qKiBHZW5lcmljIHNsYXZlIGFkZHJlc3Mgb2Ygb25lIGluc3RhbmNlIChzYW1lIGNoYWluIGFzIHRoZSBjb2xsZWN0b3IpLiAqL1xuICAgIHByaXZhdGUgYnVzQWRkck9mKGluc3Q6IGFueSk6IG51bWJlciB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgICBjb25zdCBpZCA9IFN0cmluZyhpbnN0Py5pZCB8fCAnJyk7XG4gICAgICAgICAgICBjb25zdCBhdHRycyA9IHRoaXMuY29tcEF0dHJCeUlkLmdldChpZCkgfHwge307XG4gICAgICAgICAgICBjb25zdCBjYW5kcyA9IFtcbiAgICAgICAgICAgICAgICBpbnN0Py5pMmNBZGRyLFxuICAgICAgICAgICAgICAgIHR5cGVvZiBpbnN0Py5nZXRJMkNBZGRyZXNzID09PSAnZnVuY3Rpb24nID8gaW5zdC5nZXRJMkNBZGRyZXNzKCkgOiBOYU4sXG4gICAgICAgICAgICAgICAgYXR0cnM/LmFkZHJlc3MsIGF0dHJzPy5pMmNBZGRyZXNzLCBhdHRycz8uYWRkcixcbiAgICAgICAgICAgIF07XG4gICAgICAgICAgICBmb3IgKGNvbnN0IGMgb2YgY2FuZHMpIHtcbiAgICAgICAgICAgICAgICBjb25zdCB2ID0gTnVtYmVyKGMpO1xuICAgICAgICAgICAgICAgIGlmIChOdW1iZXIuaXNGaW5pdGUodikpIHJldHVybiB2ICYgMHg3ZjtcbiAgICAgICAgICAgIH1cbiAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgIHJldHVybiAtMTtcbiAgICB9XG5cbiAgICAvKiogU25hcHNob3QgY29tcG9uZW50IGF0dHJzIGZvciBnZW5lcmljIGJ1cyBhZGRyZXNzIHJlc29sdXRpb24uICovXG4gICAgcHJpdmF0ZSBzbmFwc2hvdENvbXBBdHRycyhjb21wb25lbnRzRGVmOiBhbnlbXSk6IHZvaWQgeyAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IGRlZnMgPSBBcnJheS5pc0FycmF5KGNvbXBvbmVudHNEZWYpID8gY29tcG9uZW50c0RlZiA6IFtdO1xuICAgICAgICAgICAgdGhpcy5jb21wQXR0ckJ5SWQgPSBuZXcgTWFwKCk7XG4gICAgICAgICAgICBmb3IgKGNvbnN0IGMgb2YgZGVmcykge1xuICAgICAgICAgICAgICAgIGlmIChjICYmIGMuaWQgIT09IHVuZGVmaW5lZCkgdGhpcy5jb21wQXR0ckJ5SWQuc2V0KFN0cmluZyhjLmlkKSwgYy5hdHRycyB8fCB7fSk7XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBzbmFwc2hvdCBuZXZlciBicmVha3MgY29uc3RydWN0aW9uICovIH1cbiAgICB9XG5cbiAgICAvKiogQnVpbGQgRjQgSTJDL1NQSSBkZXZpY2Ugc3BlY3MgaW50byB3aXRoQXNzZXRzIChjYWxsZWQgcHJlLWNyZWF0ZSkuICovXG4gICAgcHJpdmF0ZSBidWlsZEJ1c1NwZWNzKHdpdGhBc3NldHM6IGFueSk6IHZvaWQge1xuICAgICAgICBjb25zdCBicmlkZ2VDdHggPSB7XG4gICAgICAgICAgICBib2FyZElkOiB0aGlzLmJvYXJkSWQsXG4gICAgICAgICAgICBvblN0YXRlVXBkYXRlOiAobXNnOiBhbnkpID0+IHsgdHJ5IHsgdGhpcy5vblN0YXRlVXBkYXRlKG1zZyk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB9LFxuICAgICAgICAgICAgZ2V0U2ltVGltZU1zOiAoKSA9PiB7IHRyeSB7IHJldHVybiB0aGlzLmdldFNpbXVsYXRlZFRpbWVNcygpOyB9IGNhdGNoIHsgcmV0dXJuIDA7IH0gfSxcbiAgICAgICAgICAgIGluc3RhbmNlczogdGhpcy5pbnN0YW5jZXMsXG4gICAgICAgICAgICBjb21wQXR0ckJ5SWQ6IHRoaXMuY29tcEF0dHJCeUlkLFxuICAgICAgICAgICAgcGluVG9OZXQ6IHRoaXMucGluVG9OZXQsXG4gICAgICAgICAgICBib2FyZFBpbkxldmVsOiAocGluOiBzdHJpbmcpID0+IHtcbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBjb25zdCB2ID0gKHRoaXMucGluU3RhdGVzIGFzIGFueSk/LltwaW5dO1xuICAgICAgICAgICAgICAgICAgICByZXR1cm4gdHlwZW9mIHYgPT09ICdib29sZWFuJyA/IHYgOiBudWxsO1xuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyByZXR1cm4gbnVsbDsgfVxuICAgICAgICAgICAgfSxcbiAgICAgICAgfTtcbiAgICAgICAgY29uc3QgYWRkcnMgPSBjb2xsZWN0STJDU2xhdmVBZGRyZXNzZXMoYnJpZGdlQ3R4KTtcbiAgICAgICAgaWYgKGFkZHJzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgICAgIGNvbnN0IGJyID0gY3JlYXRlSTJDQnJpZGdlKGJyaWRnZUN0eCk7XG4gICAgICAgICAgICAvLyBSVEMtdHlwZSBpbnN0YW5jZXMgcmlkZSB0aGUgZW5naW5lLW5hdGl2ZSByZWdmaWxlIChhdHRhY2hlZFxuICAgICAgICAgICAgLy8gYXMgYSBzaW5rIGJlbG93KSB3aXRoIE5PIHRhcC1zbGF2ZSBzcGVjOiB0aGUgdGFwLXNsYXZlXG4gICAgICAgICAgICAvLyByZWdpc3RyYXRpb24gc2hhZG93cyB0aGUgcmVnZmlsZSwgc28gZ3Vlc3QgcmVhZHMgd291bGQgY29tZVxuICAgICAgICAgICAgLy8gZnJvbSB0aGUgUlggcXVldWUg4oCUIHdoaWNoIHRoZSBlbmdpbmUgZmlsbHMgb25lIHRyYW5zZmVyIGxhdGVcbiAgICAgICAgICAgIC8vIChvYnNlcnZlZDogRFMxMzA3IHJlYWRzIDE2NToxNjU6ODUgb24gYWxsIG1hdGNoLWhlYWx0aHlcbiAgICAgICAgICAgIC8vIGNoaXBzIHdoaWxlIHdyaXRlcyBmbG93IGZpbmU7IHRoZSByZWdmaWxlIHN0YXlzIGFsbC16ZXJvc1xuICAgICAgICAgICAgLy8gYmVoaW5kIHRoZSBzaGFkb3cpLiBUaGUgbmF0aXZlIHJlZ2ZpbGUgc3RvcmVzIGd1ZXN0IHdyaXRlc1xuICAgICAgICAgICAgLy8gYW5kIHNlcnZlcyByZWFkcyB3aXRoIHBvaW50ZXIgcGVyc2lzdGVuY2Ug4oCUIGV4YWN0IERTMTMwN1xuICAgICAgICAgICAgLy8gcmVnaXN0ZXIgc2VtYW50aWNzIOKAlCB3aGlsZSB0aGUgZHJhaW4gbWlycm9ycyB0aGUgcmVncyBpbnRvXG4gICAgICAgICAgICAvLyB0aGUgSlMgbW9kZWwgZm9yIGxpdmUgdGVsZW1ldHJ5IChzZWUgZHJhaW5SdGMpLiBOYXJyb3dseVxuICAgICAgICAgICAgLy8gc2NvcGVkIHRvIFJUQyB0eXBlczogZXZlcnkgb3RoZXIgYWRkcmVzcyBrZWVwcyB0aGUgb2JzZXJ2ZXJcbiAgICAgICAgICAgIC8vIHNwZWMgKHN0YXR1cyBxdW8gYW50ZSwgemVybyByZWdyZXNzaW9uIHN1cmZhY2UpLlxuICAgICAgICAgICAgbGV0IHJ0Y0FkZHJzOiBTZXQ8bnVtYmVyPiA9IG5ldyBTZXQoKTtcbiAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgZm9yIChjb25zdCBpbnN0IG9mIHRoaXMuaW5zdGFuY2VzLnZhbHVlcygpKSB7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHQgPSBTdHJpbmcoKGluc3QgYXMgYW55KT8udHlwZSB8fCAnJykudG9Mb3dlckNhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgLy8gRFMxMzA3UlRDTG9naWMgZXhwb3NlcyBvbkkyQ1dyaXRlUmVnaXN0ZXIgKHJlZ2lzdGVyXG4gICAgICAgICAgICAgICAgICAgIC8vIHdyaXRlcykgYnV0IE5PVCBvbkkyQ1N0YXJ0IOKAlCBnYXRpbmcgdGhlIGV4Y2x1c2lvbiBvblxuICAgICAgICAgICAgICAgICAgICAvLyBvbkkyQ1N0YXJ0IGFsb25lIG1pc3NlZCBpdCwgc28gYSB0YXAgc3BlYyBzaGFkb3dlZFxuICAgICAgICAgICAgICAgICAgICAvLyB0aGUgZW5naW5lIHJlZ2ZpbGUgYW5kIHJlYWRzIGRyYWluZWQgdGhlIGVtcHR5IHRhcFxuICAgICAgICAgICAgICAgICAgICAvLyBxdWV1ZSAoMHhGRjogVjQwNyBjb21ibyBSVEM6MTY1OjE2NToxNjUpLiBBY2NlcHRcbiAgICAgICAgICAgICAgICAgICAgLy8gZWl0aGVyIHN1cmZhY2U7IHRoZSByZWdmaWxlIGlzIHRoZSByaWRlIGZvciBib3RoLlxuICAgICAgICAgICAgICAgICAgICBpZiAoKHQgPT09ICdvcGVuaHctZHMxMzA3LXJ0YycgfHwgdCA9PT0gJ3dva3dpLWRzMTMwNy1ydGMnKVxuICAgICAgICAgICAgICAgICAgICAgICAgJiYgKHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5vbkkyQ1N0YXJ0ID09PSAnZnVuY3Rpb24nXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfHwgdHlwZW9mIChpbnN0IGFzIGFueSk/Lm9uSTJDV3JpdGVSZWdpc3RlciA9PT0gJ2Z1bmN0aW9uJykpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHYgPSB0aGlzLmJ1c0FkZHJPZihpbnN0KTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmICh2ID49IDApIHJ0Y0FkZHJzLmFkZCh2ICYgMHg3Zik7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9IGNhdGNoIHsgLyogbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAgICAgLy8gRlQ1MzM2IHRvdWNoIChvcGVuaHctaWxpOTM0MS10b3VjaCBhdCAweDM4KTogc2FtZSBzaGFkb3dcbiAgICAgICAgICAgIC8vIGhhemFyZCBhcyBSVEMg4oCUIHRoZSB0YXAgc3BlYyB3b3VsZCBzZXJ2ZSBGVDYyMDYtZm9ybWF0XG4gICAgICAgICAgICAvLyBieXRlcyBvbmUgdHJhbnNmZXIgbGF0ZSB3aGlsZSB0aGUgcmVnZmlsZSBzaXRzIGJlaGluZCBpdC5cbiAgICAgICAgICAgIC8vIFRoZSByZWdmaWxlIGlzIHRoZSByZWFkIHBhdGg7IGRyYWluRnQ1MzM2IG1pcnJvcnMgdGhlXG4gICAgICAgICAgICAvLyBjb21wb25lbnQgdG91Y2ggc3RhdGUgaW50byBpdCAoRlQ1MzM2IHJlZ2lzdGVyIGZvcm1hdCkuXG4gICAgICAgICAgICBsZXQgZnRBZGRyczogU2V0PG51bWJlcj4gPSBuZXcgU2V0KCk7XG4gICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgIGZvciAoY29uc3QgaW5zdCBvZiB0aGlzLmluc3RhbmNlcy52YWx1ZXMoKSkge1xuICAgICAgICAgICAgICAgICAgICBjb25zdCB0ID0gU3RyaW5nKChpbnN0IGFzIGFueSk/LnR5cGUgfHwgJycpLnRvTG93ZXJDYXNlKCk7XG4gICAgICAgICAgICAgICAgICAgIGlmICh0ID09PSAnb3Blbmh3LWlsaTkzNDEtdG91Y2gnXG4gICAgICAgICAgICAgICAgICAgICAgICAmJiB0eXBlb2YgKGluc3QgYXMgYW55KT8uZnQ1MzM2UmVnaXN0ZXIgPT09ICdmdW5jdGlvbicpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHYgPSB0aGlzLmJ1c0FkZHJPZihpbnN0KTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmICh2ID49IDApIGZ0QWRkcnMuYWRkKHYgJiAweDdmKTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBuZXZlciBicmVha3MgYm9vdCAqLyB9XG4gICAgICAgICAgICAvLyBPd25lciBndWFyZDogZmFjYWRlIHBhcnNlSTJjIHJ1bnMgRVZFUlkgc3BlYyBoYW5kbGVyIG9uIHRoZVxuICAgICAgICAgICAgLy8gc2FtZSBldmVudCBzdHJlYW0sIGFuZCBhbGwgc3BlY3Mgc2hhcmUgT05FIGJyaWRnZS4gV2l0aG91dFxuICAgICAgICAgICAgLy8gYW4gb3duZXIgY2hlY2ssIHNpYmxpbmcgc3BlY3MnIG9uV3JpdGUgcmUtZGVsaXZlcnMgZXZlcnlcbiAgICAgICAgICAgIC8vIGJ5dGUgdG8gdGhlIGNsYWltZWQgc2xhdmUgKE4gc3BlY3MgPSBOIGRlbGl2ZXJpZXM6IEFEWEwzNDVcbiAgICAgICAgICAgIC8vIFBPV0VSX0NUTCBhcnJpdmVkIGFzIFsweDJELDB4MkQsMHgwOF0pLiBPbmx5IHRoZSBvd25pbmdcbiAgICAgICAgICAgIC8vIHNwZWMgKGl0cyBhZGRyZXNzIG1hdGNoZWQgdGhlIFNUQVJUKSBmb3J3YXJkcyB3cml0ZXMvc3RvcC5cbiAgICAgICAgICAgIGxldCBjdXJPd25lciA9IC0xO1xuICAgICAgICAgICAgd2l0aEFzc2V0cy5pMmMgPSBhZGRycy5zbGljZSgwLCA4KS5maWx0ZXIoKGEpID0+ICFydGNBZGRycy5oYXMoYSAmIDB4N2YpICYmICFmdEFkZHJzLmhhcyhhICYgMHg3ZikpLm1hcCgoYSkgPT4gKHtcbiAgICAgICAgICAgICAgICBwZXJpcGhlcmFsOiAnSTJDMScsXG4gICAgICAgICAgICAgICAgYWRkcmVzczogYSxcbiAgICAgICAgICAgICAgICAvLyBDbGFpbSByZWFkLW1vZGUgb24gRVZFUlkgc3RhcnQ6IHRoZSBmYWNhZGUgZmlyZXMgb25TdGFydFxuICAgICAgICAgICAgICAgIC8vIGZvciB3cml0ZSBhbmQgcmVwZWF0ZWQtc3RhcnQtcmVhZCBhbGlrZSAocGFyc2VJMmMgcGFzc2VzXG4gICAgICAgICAgICAgICAgLy8gZmFsc2UgYWx3YXlzKSwgYW5kIEkyQ1Byb3RvY29sIG9ubHkgZHJhaW5zIHRoZSBwb2ludGVyXG4gICAgICAgICAgICAgICAgLy8gd3JpdGUgKyBmaWxscyBpdHMgcmVhZCBxdWV1ZSB3aGVuIGNsYWltZWQgd2l0aCByZWFkPXRydWUuXG4gICAgICAgICAgICAgICAgLy8gQ2xhaW1pbmcgZmFsc2Ugc3RhcnZlZCBldmVyeSBicmlkZ2Utc2VydmVkIHJlYWQgKHF1ZXVlXG4gICAgICAgICAgICAgICAgLy8gbmV2ZXIgZmlsbGVkIC0+IDB4RkY7IEY0IHN3ZWVwIGkyYzE6IEJNUF9JRDpGRiwgQURYTDowKS5cbiAgICAgICAgICAgICAgICAvLyBPbiBhIHBsYWluIHdyaXRlIFNUQVJUIHRoZSBwZW5kaW5nIGJ1ZmZlciBpcyBlbXB0eSBhbmRcbiAgICAgICAgICAgICAgICAvLyB0aGUgc3RvcC1jb21taXQgcGF0aCBpcyB1bmNoYW5nZWQuXG4gICAgICAgICAgICAgICAgLy8gRmFjYWRlIG5vdyBwYXNzZXMgdGhlIG1hdGNoZWQgYWRkcmVzczogb25seSB0aGUgb3duaW5nXG4gICAgICAgICAgICAgICAgLy8gc3BlYyBjbGFpbXMgKG90aGVyIHNwZWNzJyBzdGFydHMgd291bGQgY2xvYmJlciB0aGVcbiAgICAgICAgICAgICAgICAvLyBicmlkZ2UncyBhY3RpdmUgc2xhdmUgd2l0aCB0aGUgd3JvbmcgbW9kZWwpLiBDbGFpbVxuICAgICAgICAgICAgICAgIC8vIG1vZGUgYnkgcGVuZGluZyBzdGF0ZTogYSByZXBlYXRlZCBTVEFSVCB3aXRoIHBvaW50ZXJcbiAgICAgICAgICAgICAgICAvLyBieXRlcyBidWZmZXJlZCBpcyBhIHJlYWQgKGRyYWluK2ZpbGwpOyBhIGZyZXNoIFNUQVJUXG4gICAgICAgICAgICAgICAgLy8gaXMgYSB3cml0ZSAocG9pbnRlciBieXRlcyBtdXN0IGxhbmQgYXMgcmVnaXN0ZXItc2VsZWN0XG4gICAgICAgICAgICAgICAgLy8gZm9yIGN1c3RvbSBtb2RlbHMgbGlrZSBBRFhMMzQ1IHdob3NlIGV4cGVjdGluZ1JlZ2lzdGVyXG4gICAgICAgICAgICAgICAgLy8gcmVzZXRzIG9uIHJlYWQtY2xhaW1zKS4gTWFya2VyIHJlLWNsYWltcyByZWFkLW1vZGUuXG4gICAgICAgICAgICAgICAgb25TdGFydDogKGFkZHI6IG51bWJlcikgPT4geyBpZiAoYWRkciAmJiBhZGRyICE9PSBhKSByZXR1cm47IGN1ck93bmVyID0gYTsgdHJ5IHsgKHRoaXMgYXMgYW55KS5mNEkyY0J1c3kgPSB0cnVlOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH0gdHJ5IHsgYnIuc3RhcnQoYSwgYnIucGVuZGluZ0J5dGVzKCkgPiAwKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH0sXG4gICAgICAgICAgICAgICAgb25Xcml0ZTogKGI6IG51bWJlcikgPT4geyBpZiAoY3VyT3duZXIgIT09IGEpIHJldHVybjsgdHJ5IHsgYnIud3JpdGUoTnVtYmVyKGIpICYgMHhmZik7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB9LFxuICAgICAgICAgICAgICAgIC8vIE9uZSBtYXJrZXIgcGVyIHJlYWQgdHJhbnNhY3Rpb24gKGZhY2FkZSBwdXNoX3J4IEZJRk8pOlxuICAgICAgICAgICAgICAgIC8vIHJldHVybiB0aGUgbW9kZWwncyB3aG9sZSBxdWV1ZWQgY2h1bmssIG5vdCBvbmUgYnl0ZS5cbiAgICAgICAgICAgICAgICAvLyBOb24tb3duaW5nIHNwZWNzIHN0YXkgc2lsZW50IChtYXJrZXIgYWRkciBkZW11eCkuXG4gICAgICAgICAgICAgICAgb25SZWFkOiAoYWRkcjogbnVtYmVyKSA9PiB7IGlmIChhZGRyICYmIGFkZHIgIT09IGEpIHJldHVybiBbXTsgdHJ5IHsgYnIuc3RhcnQoYSwgdHJ1ZSk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB0cnkgeyByZXR1cm4gYnIucmVhZENodW5rKDMyKTsgfSBjYXRjaCB7IHJldHVybiBbMHhmZl07IH0gfSxcbiAgICAgICAgICAgICAgICBvblN0b3A6ICgpID0+IHsgaWYgKGN1ck93bmVyICE9PSBhKSByZXR1cm47IGN1ck93bmVyID0gLTE7IHRyeSB7ICh0aGlzIGFzIGFueSkuZjRJMmNCdXN5ID0gZmFsc2U7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB0cnkgeyBici5zdG9wKCk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB9LFxuICAgICAgICAgICAgfSkpO1xuICAgICAgICAgICAgLy8gRmluZSBzdGVwcGluZyB3aGlsZSB0YXAtc2VydmVkIEkyQyBkZXZpY2VzIGV4aXN0OiB0aGUgZmFjYWRlXG4gICAgICAgICAgICAvLyBkcmFpbnMgYnVzIGV2ZW50cyAoZmlsbHMpIG9uY2UgcGVyIGV4ZWN1dGUoKSBjYWxsLCBzbyB3aXRoXG4gICAgICAgICAgICAvLyBTeXNUaWNrLXNpemVkIGNvYXJzZSBzbGljZXMgYSB3aG9sZSByZWFkIHRyYW5zYWN0aW9uIGNvbXBsZXRlc1xuICAgICAgICAgICAgLy8gaW5zaWRlIG9uZSBzbGljZSBhbmQgdGhlIGd1ZXN0IGNvbnN1bWVzIHRoZSBQUkVWSU9VUyBmaWxsXG4gICAgICAgICAgICAvLyAoc2hpZnQtYnktb25lLXRyYW5zYWN0aW9uOiBCTVAgSUQgcmVhZCBGRiwgVVQgcmVhZCB0aGUgSURcbiAgICAgICAgICAgIC8vIGJ5dGVzIOKAlCBmYWNhZGUgZG9jIHByZXNjcmliZXMgc21hbGwgYnVkZ2V0cyBhcm91bmQgcmVhZHMpLlxuICAgICAgICAgICAgLy8gc3RlcENvYXJzZUNodW5rZWQgY2FwcyBpdHMgc2xpY2UgYXQgNDA5NiB3aGlsZSB0aGlzIGlzIHNldC5cbiAgICAgICAgICAgIHRyeSB7ICh0aGlzIGFzIGFueSkuZjRJMmNGaW5lID0gd2l0aEFzc2V0cy5pMmMubGVuZ3RoID4gMDsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAvLyBWaXJ0dWFsIHNsYXZlcyAoYnVzIHByb2dyZXNzKTogdGhlIGNvcmUgc3RhbGxzIHRyYW5zYWN0aW9uc1xuICAgICAgICAgICAgLy8gd2l0aCBubyBkZXZpY2UgYXR0YWNoZWQsIHNvIGF0dGFjaCB0aGUgcGFja2FnZSdzIG93biBkZXZpY2VzXG4gICAgICAgICAgICAvLyBhdCB0aGUgb3duZWQgYWRkcmVzc2VzIOKAlCBPTEVEIHBhaXJzIGdldCBvbGVkLCBldmVyeXRoaW5nIGVsc2VcbiAgICAgICAgICAgIC8vIGEgcmVnZmlsZSBBQ0stc2luayAoUlRDIHR5cGVzOiB0aGUgcmVnZmlsZSBJUyB0aGUgcmVhZCBwYXRoIOKAlFxuICAgICAgICAgICAgLy8gbm8gdGFwLXNsYXZlIHNwZWMgc2hhZG93cyBpdDsgc2VlIGFib3ZlKS4gT2JzZXJ2ZXIgc3BlY3MgYWJvdmVcbiAgICAgICAgICAgIC8vIGZlZWQgdGhlIHJlYWwgY29tcG9uZW50IG1vZGVscyAoQVZSLWFkYXB0ZXIgcGF0dGVybiwgemVyb1xuICAgICAgICAgICAgLy8gcGF0Y2hlcykuXG4gICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgIGNvbnN0IG9sZWQgPSBhZGRycy5maWx0ZXIoKGEpID0+IHtcbiAgICAgICAgICAgICAgICAgICAgZm9yIChjb25zdCBpbnN0IG9mIHRoaXMuaW5zdGFuY2VzLnZhbHVlcygpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCB0ID0gU3RyaW5nKChpbnN0IGFzIGFueSk/LnR5cGUgfHwgJycpLnRvTG93ZXJDYXNlKCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoKHQuaW5jbHVkZXMoJ3NzZDEzMDYnKSB8fCB0LmluY2x1ZGVzKCdvbGVkJykpICYmIHRoaXMuYnVzQWRkck9mKGluc3QpID09PSBhKSByZXR1cm4gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICByZXR1cm4gZmFsc2U7XG4gICAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICAgICAgY29uc3Qgc2lua3MgPSBhZGRycy5maWx0ZXIoKGEpID0+ICFvbGVkLmluY2x1ZGVzKGEpKTtcbiAgICAgICAgICAgICAgICBjb25zdCBleHQgPSAod2l0aEFzc2V0cy5leHRfZGV2aWNlcyAmJiB0eXBlb2Ygd2l0aEFzc2V0cy5leHRfZGV2aWNlcyA9PT0gJ29iamVjdCcpXG4gICAgICAgICAgICAgICAgICAgID8gd2l0aEFzc2V0cy5leHRfZGV2aWNlcyA6IHt9O1xuICAgICAgICAgICAgICAgIGlmIChvbGVkLmxlbmd0aCA+IDApIHtcbiAgICAgICAgICAgICAgICAgICAgZXh0Lm9sZWQgPSB7IGkyYzogJ0kyQzEnLCBhZGRyOiBvbGVkWzBdIH07XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGlmIChzaW5rcy5sZW5ndGggPiAwKSB7XG4gICAgICAgICAgICAgICAgICAgIC8vIEFsbCB0YXAgYWRkcmVzc2VzICh3YXMgc2xpY2UoMCw0KSk6IGFkZHJlc3NlcyBwYXN0IHRoZVxuICAgICAgICAgICAgICAgICAgICAvLyBjYXAgaGFkIG5vIGF0dGFjaGVkIGRldmljZSBhbmQgdGhlIGNvcmUgTkFDS2VkIHRoZVxuICAgICAgICAgICAgICAgICAgICAvLyBhZGRyZXNzIG91dHJpZ2h0IChGNCBzd2VlcDogQkgxNzUwL1NIVDMxL0FEUzExMTVcbiAgICAgICAgICAgICAgICAgICAgLy8gZW5kVHJhbnNtaXNzaW9uPTMgYXQgMHgyMy8weDQ0LzB4NDgpLlxuICAgICAgICAgICAgICAgICAgICBleHQucmVnZmlsZSA9IHNpbmtzLnNsaWNlKDAsIDgpLm1hcCgoYWRkcmVzcykgPT4gKHtcbiAgICAgICAgICAgICAgICAgICAgICAgIHBlcmlwaGVyYWw6ICdJMkMxJywgYWRkcmVzcywgc2l6ZTogMjU2LCBpbml0OiBbXSxcbiAgICAgICAgICAgICAgICAgICAgfSkpO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB3aXRoQXNzZXRzLmV4dF9kZXZpY2VzID0gZXh0O1xuICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGRldmljZXMgbmV2ZXIgYnJlYWsgYm9vdCAqLyB9XG4gICAgICAgIH1cbiAgICAgICAgbGV0IGhhc1NwaSA9IGZhbHNlO1xuICAgICAgICB0cnkge1xuICAgICAgICAgICAgZm9yIChjb25zdCBpbnN0IG9mIHRoaXMuaW5zdGFuY2VzLnZhbHVlcygpKSB7XG4gICAgICAgICAgICAgICAgaWYgKHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5vblNQSUJ5dGUgPT09ICdmdW5jdGlvbidcbiAgICAgICAgICAgICAgICAgICAgfHwgdHlwZW9mIChpbnN0IGFzIGFueSk/Lm9uU1BJQnl0ZUV4Y2hhbmdlID09PSAnZnVuY3Rpb24nKSB7IGhhc1NwaSA9IHRydWU7IGJyZWFrOyB9XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAvLyBTRCBjYXJkIGluIFNQSSBtb2RlOiB0aGUgZW5naW5lIGFuc3dlcnMgc3luY2hyb25vdXNseSB2aWEgaXRzXG4gICAgICAgIC8vIG1vZGVsLXNpZGUgZGV2aWNlIChleHRfZGV2aWNlcy5zcGlfc2Qg4oCUIHRoZSBKUyB0YXAgcm91bmQtdHJpcCBpc1xuICAgICAgICAvLyBzdHJ1Y3R1cmFsbHkgb25lIHRyYW5zZmVyIGxhdGUgZm9yIENNRDE3IGJsb2NrIHJlYWRzKS4gQXR0YWNoIHRoZVxuICAgICAgICAvLyBtb2RlbCBoZXJlICh0YXBzIHNuYXBzaG90IGF0IGluaXQpIGFuZCBzdXBwcmVzcyB0aGUgSlMtc2lkZSBNSVNPXG4gICAgICAgIC8vIHJlcGx5IGJlbG93ICh0aGUgYnJpZGdlIHN0aWxsIGZlZWRzIHRoZSBjb21wb25lbnQgbW9kZWwgc28gaXRzXG4gICAgICAgIC8vIHRlbGVtZXRyeSBzdGF5cyBsaXZlOyBpdHMgYnl0ZXMgbmV2ZXIgcmVhY2ggdGhlIHdpcmUpLlxuICAgICAgICAvLyAxNjM4NCBibG9ja3MgPSA4TUIgc28gQ1NEIGNhcGFjaXR5IGRlY29kZXMgdmFsaWQgZm9yIFNkRmF0IGluaXQuXG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgICBmb3IgKGNvbnN0IGluc3Qgb2YgdGhpcy5pbnN0YW5jZXMudmFsdWVzKCkpIHtcbiAgICAgICAgICAgICAgICBjb25zdCB0ID0gU3RyaW5nKChpbnN0IGFzIGFueSk/LnR5cGUgfHwgJycpLnRvTG93ZXJDYXNlKCk7XG4gICAgICAgICAgICAgICAgaWYgKHQgIT09ICdvcGVuaHctc2QtY2FyZCcgJiYgIXQuaW5jbHVkZXMoJ3NkX2NhcmQnKSAmJiAhdC5pbmNsdWRlcygnLXNkJykpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgIC8vIENTIG5ldCDihpIgYm9hcmQgcGluIGxhYmVsIChzYW1lIGRpc2NvdmVyeSBhcyB0aGUgU1BJXG4gICAgICAgICAgICAgICAgLy8gYnJpZGdlIGJlbG93OyB0aGUgbW9kZWwgZ2F0ZXMgb24gaXQgbGlrZSByZWFsIHNpbGljb24pLlxuICAgICAgICAgICAgICAgIGxldCBzZENzOiBzdHJpbmcgfCBudWxsID0gbnVsbDtcbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBwaW5zOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgcCA9IChpbnN0IGFzIGFueSk/LnBpbnM7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAocCAmJiB0eXBlb2YgcCA9PT0gJ29iamVjdCcpIHBpbnMucHVzaCguLi5PYmplY3Qua2V5cyhwKSk7XG4gICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICBjb25zdCBjYW5kcyA9IHBpbnMuZmlsdGVyKChwKSA9PiAvXihDU3xDU058TlNTfFNTfFNURSkkL2kudGVzdChTdHJpbmcocCB8fCAnJykudHJpbSgpKSk7XG4gICAgICAgICAgICAgICAgICAgIGZvciAoY29uc3QgY3Agb2YgWy4uLmNhbmRzLCAnQ1MnXSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBuZXQgPSAodGhpcyBhcyBhbnkpLnBpblRvTmV0Py5nZXQ/LihgJHsoaW5zdCBhcyBhbnkpPy5pZH06JHtjcH1gKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAobmV0ID09PSB1bmRlZmluZWQpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGZvciAoY29uc3QgW25vZGUsIG5ldElkXSBvZiAodGhpcyBhcyBhbnkpLnBpblRvTmV0KSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChuZXRJZCAhPT0gbmV0KSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3Qgc2VwID0gbm9kZS5pbmRleE9mKCc6Jyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChzZXAgPCAwKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKG5vZGUuc2xpY2UoMCwgc2VwKSAhPT0gdGhpcy5ib2FyZElkKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc2RDcyA9IG5vZGUuc2xpY2Uoc2VwICsgMSkudG9VcHBlckNhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoc2RDcykgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogZGlzY292ZXJ5IG5ldmVyIGJyZWFrcyBib290ICovIH1cbiAgICAgICAgICAgICAgICBjb25zdCBleHQgPSAod2l0aEFzc2V0cy5leHRfZGV2aWNlcyAmJiB0eXBlb2Ygd2l0aEFzc2V0cy5leHRfZGV2aWNlcyA9PT0gJ29iamVjdCcpXG4gICAgICAgICAgICAgICAgICAgID8gd2l0aEFzc2V0cy5leHRfZGV2aWNlcyA6IHt9O1xuICAgICAgICAgICAgICAgIC8vIGNzOm51bGwgKGVuZ2luZSBkZXZpY2UgYWx3YXlzIHNlbGVjdGVkLCBhcyBpbiB0aGUgb3duZXJcbiAgICAgICAgICAgICAgICAvLyB0ZXN0X3NwaV9zZF9hcmR1aW5vIGhhcm5lc3MpOiB3aXRoIGNzOjxwaW4+IHRoZSBlbmdpbmVcbiAgICAgICAgICAgICAgICAvLyBkZXZpY2UgbmV2ZXIgYW5zd2VyZWQgU2RGYXQncyBpbml0IHNlcXVlbmNlIGluLWJyb3dzZXJcbiAgICAgICAgICAgICAgICAvLyAoU0QuYmVnaW4gaGFuZyBhZnRlciBGU19SRUFEWSwgRjQgc3dlZXApIGV2ZW4gdGhvdWdoIHRoZVxuICAgICAgICAgICAgICAgIC8vIHNhbWUgc2tldGNoIHBhc3NlcyBlbmdpbmUtc2lkZS4gVGhlIEpTIGJyaWRnZSBzdGlsbFxuICAgICAgICAgICAgICAgIC8vIENTLWdhdGVzIG1vZGVsIHRlbGVtZXRyeTsgdGhlIHdpcmUtbGV2ZWwgZGV2aWNlIGlnbm9yZXNcbiAgICAgICAgICAgICAgICAvLyBDUyBlZGdlcyBpdCBhbHJlYWR5IHRvbGVyYXRlZCBpbiB0aGUgb3duZXIgaGFybmVzcy5cbiAgICAgICAgICAgICAgICAvLyBFWENFUFRJT04gKHNoYXJlZC1idXMgc2hhZG93aW5nLCBub2RlLXByb3Zlbik6IG9uIFNQSTEgYVxuICAgICAgICAgICAgICAgIC8vIGNzLWxlc3MgZGV2aWNlIGlzIEFMV0FZUyBzZWxlY3RlZCBieSB0aGUgZW5naW5lXG4gICAgICAgICAgICAgICAgLy8gKHBlcmlwaGVyYWxzL3NwaS5ycyBzZWxfc3RhdGU6IGNzPU5vbmUgY291bnRzIGFzIGFzc2VydGVkXG4gICAgICAgICAgICAgICAgLy8gYW5kIFNEIGVudHJpZXMgcHJlY2VkZSByZWdmaWxlcy90YXBzIGluXG4gICAgICAgICAgICAgICAgLy8gZmluZF9zcGlfZGV2aWNlcyksIHNvIGNzOm51bGwgU0Qgc3RhcnZlcyBldmVyeSBOUkYyNC9cbiAgICAgICAgICAgICAgICAvLyBNRlJDNTIyIHJlZ2ZpbGUgQU5EIHRhcCBwZWVyIG9uIHRoZSBidXMgKHNwaTMtcmVhZGJhY2s6XG4gICAgICAgICAgICAgICAgLy8gTUZSQ19WRVI6RkYgTlJGX1NUQVRVUzpGRikuIFdoZW4gYSByZWdmaWxlIHBlZXIgc2hhcmVzXG4gICAgICAgICAgICAgICAgLy8gU1BJMSwgcmVnaXN0ZXIgU0Qgd2l0aCBpdHMgZGlzY292ZXJlZCBDUyBwaW4gaW5zdGVhZFxuICAgICAgICAgICAgICAgIC8vIChub2RlIHByb2JlOiBDTUQwIGFuc3dlcnMgaWRlbnRpY2FsbHksIFIxIGFmdGVyIGlkbGVcbiAgICAgICAgICAgICAgICAvLyBwb2xsaW5nLCB3aXRoIGNzOidQQzYnKS4gU0Qtb25seSBib2FyZHMga2VlcCBjczpudWxsLlxuICAgICAgICAgICAgICAgIGxldCBoYXNSZlBlZXIgPSBmYWxzZTtcbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBmb3IgKGNvbnN0IHBlZXIgb2YgdGhpcy5pbnN0YW5jZXMudmFsdWVzKCkpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHB0ID0gU3RyaW5nKChwZWVyIGFzIGFueSk/LnR5cGUgfHwgJycpLnRvTG93ZXJDYXNlKCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAocHQgPT09ICdvcGVuaHctbnJmMjRsMDEnIHx8IHB0ID09PSAnb3Blbmh3LW1mcmM1MjInIHx8IHB0ID09PSAnd29rd2ktbWZyYzUyMicpIHsgaGFzUmZQZWVyID0gdHJ1ZTsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBwZWVyIHNjYW4gbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAgICAgICAgIGlmICghZXh0LnNwaV9zZCkgZXh0LnNwaV9zZCA9IFt7IHBlcmlwaGVyYWw6ICdTUEkxJywgYmxvY2tzOiA4MTkyLCBjczogaGFzUmZQZWVyICYmIHNkQ3MgPyBzZENzIDogbnVsbCB9XTtcbiAgICAgICAgICAgICAgICAvLyBGUyBpbWFnZSBzZWVkIChwcmVidWlsdCBGQVQxNiwgSEVMTE8uVFhUKTogdHVybnMgdGhlXG4gICAgICAgICAgICAgICAgLy8gYmxvY2sgZGV2aWNlIGludG8gYSBtb3VudGFibGUgdm9sdW1lIGZvciBGUy1sZXZlbCBjZWxscy5cbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBpbWcgPSAodGhpcyBhcyBhbnkpLnNkSW1hZ2VCeXRlcztcbiAgICAgICAgICAgICAgICAgICAgaWYgKGltZyAmJiBpbWcubGVuZ3RoID4gMCAmJiAoZXh0LnNwaV9zZCBhcyBhbnlbXSlbMF0pIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIChleHQuc3BpX3NkIGFzIGFueVtdKVswXS5kYXRhID0gaW1nO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIHNlZWQgbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAgICAgICAgIHdpdGhBc3NldHMuZXh0X2RldmljZXMgPSBleHQ7XG4gICAgICAgICAgICAgICAgLy8gV2FudGVkIChub3QgeWV0IGNvbmZpcm1lZCk6IGxvYWRGaXJtd2FyZSBjb25maXJtcyB0aGVcbiAgICAgICAgICAgICAgICAvLyBleHBvcnQgZXhpc3RzIGFuZCBmbGlwcyBzZE1vZGVsTGl2ZTsgb25CeXRlIHNraXBzIHRoZVxuICAgICAgICAgICAgICAgIC8vIEpTIHJlcGx5IG9ubHkgdGhlbi4gVW5jb25maXJtZWQgKG9sZCBieXRlcykga2VlcHMgdGhlXG4gICAgICAgICAgICAgICAgLy8gbGVnYWN5IEpTIHBhdGgg4oCUIGRlZ3JhZGVkIHJlYWRzLCBuZXZlciBhIHNpbGVudCBoYW5nLlxuICAgICAgICAgICAgICAgICh0aGlzIGFzIGFueSkuc2RNb2RlbFdhbnRlZCA9IHRydWU7XG4gICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBzZCBhdHRhY2ggbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAvLyBOUkYyNEwwMSAvIE1GUkM1MjIgcmVnaXN0ZXIgZmlsZXMgKGVuZ2luZSBzeW5jaHJvbm91cyBTUElcbiAgICAgICAgLy8gZGV2aWNlcywgZXh0X2RldmljZXMuc3BpUmVnZmlsZXMpOiB0aGUgSlMgdGFwIHJvdW5kLXRyaXAgaXNcbiAgICAgICAgLy8gb25lIHRyYW5zZmVyIGxhdGUgZm9yIHJlZ2lzdGVyIHJlYWRiYWNrcyBpbnNpZGUgb25lIGNvYXJzZVxuICAgICAgICAvLyBzdGVwLCBzbyB3aXJlIGFuc3dlcnMgY29tZSBmcm9tIHRoZSBtb2RlbCAoc2FtZSBwYXR0ZXJuIGFzXG4gICAgICAgIC8vIHNwaV9zZCBhYm92ZSkuIENTIHBpbiByZXNvbHZlZCBwZXIgaW5zdGFuY2UgZnJvbSBpdHMgbmV0XG4gICAgICAgIC8vIChNRlJDNTIyIENTIGlzIG5hbWVkIFNEQSDigJQgZ2V0Q1NQaW5OYW1lKCk7IE5SRjI0IENTTikuXG4gICAgICAgIC8vIFBlcmlwaGVyYWwgaXMgU1BJMTogdGhlIHJ1bm5lciB0YXBzIFNQSTEgb25seSwgZGV2aWNlcyBhcmVcbiAgICAgICAgLy8gc2VwYXJhdGVkIGJ5IENTIHBpbiAoY29tcG9uZW50cyBzcGkzLXJlYWRiYWNrIHdpcmluZzpcbiAgICAgICAgLy8gTUZSQyBQQTQsIE5SRiBQQjEzKS5cbiAgICAgICAgbGV0IHJmQ3NQaW5zOiBTZXQ8c3RyaW5nPiA9IG5ldyBTZXQoKTtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IHJmSW5pdE1mcmMgPSBuZXcgQXJyYXkoMTI4KS5maWxsKDApOyByZkluaXRNZnJjWzB4MzddID0gMHg5MjsgLy8gVmVyc2lvblJlZyB2MlxuICAgICAgICAgICAgY29uc3QgcmZJbml0TnJmID0gWzB4MDgsIDB4M0YsIDB4MDMsIDB4MDMsIDB4MDMsIDB4MDIsIDB4MEUsIDB4MEVdO1xuICAgICAgICAgICAgZm9yIChjb25zdCBpbnN0IG9mIHRoaXMuaW5zdGFuY2VzLnZhbHVlcygpKSB7XG4gICAgICAgICAgICAgICAgY29uc3QgdCA9IFN0cmluZygoaW5zdCBhcyBhbnkpPy50eXBlIHx8ICcnKS50b0xvd2VyQ2FzZSgpO1xuICAgICAgICAgICAgICAgIGNvbnN0IGlzTnJmID0gdCA9PT0gJ29wZW5ody1ucmYyNGwwMSc7XG4gICAgICAgICAgICAgICAgY29uc3QgaXNNZnJjID0gdCA9PT0gJ29wZW5ody1tZnJjNTIyJyB8fCB0ID09PSAnd29rd2ktbWZyYzUyMic7XG4gICAgICAgICAgICAgICAgaWYgKCFpc05yZiAmJiAhaXNNZnJjKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICBsZXQgcmZDczogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgcGluczogc3RyaW5nW10gPSBbXTtcbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHAgPSAoaW5zdCBhcyBhbnkpPy5waW5zO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHAgJiYgdHlwZW9mIHAgPT09ICdvYmplY3QnKSBwaW5zLnB1c2goLi4uT2JqZWN0LmtleXMocCkpO1xuICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgY29uc3QgY2FuZHMgPSBwaW5zLmZpbHRlcigocCkgPT4gaXNNZnJjXG4gICAgICAgICAgICAgICAgICAgICAgICA/IC9eKFNEQXxDU3xDU058TlNTfFNTfFNURSkkL2kudGVzdChTdHJpbmcocCB8fCAnJykudHJpbSgpKVxuICAgICAgICAgICAgICAgICAgICAgICAgOiAvXihDU058Q1N8TlNTfFNTfFNURSkkL2kudGVzdChTdHJpbmcocCB8fCAnJykudHJpbSgpKSk7XG4gICAgICAgICAgICAgICAgICAgIGZvciAoY29uc3QgY3Agb2YgWy4uLmNhbmRzLCBpc01mcmMgPyAnU0RBJyA6ICdDU04nXSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBuZXQgPSAodGhpcyBhcyBhbnkpLnBpblRvTmV0Py5nZXQ/LihgJHsoaW5zdCBhcyBhbnkpPy5pZH06JHtjcH1gKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAobmV0ID09PSB1bmRlZmluZWQpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGZvciAoY29uc3QgW25vZGUsIG5ldElkXSBvZiAodGhpcyBhcyBhbnkpLnBpblRvTmV0KSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChuZXRJZCAhPT0gbmV0KSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3Qgc2VwID0gbm9kZS5pbmRleE9mKCc6Jyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChzZXAgPCAwKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKG5vZGUuc2xpY2UoMCwgc2VwKSAhPT0gdGhpcy5ib2FyZElkKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgcmZDcyA9IG5vZGUuc2xpY2Uoc2VwICsgMSkudG9VcHBlckNhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAocmZDcykgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogZGlzY292ZXJ5IG5ldmVyIGJyZWFrcyBib290ICovIH1cbiAgICAgICAgICAgICAgICAvLyBObyByZXNvbHZlZCBDUyBwaW4gLT4gZG8gbm90IGF0dGFjaDogYSBjczpudWxsIHJlZ2ZpbGVcbiAgICAgICAgICAgICAgICAvLyBpcyBhbHdheXMtc2VsZWN0ZWQgaW4gdGhlIGVuZ2luZSAoc2VsX3N0YXRlKSBhbmQgd291bGRcbiAgICAgICAgICAgICAgICAvLyBzaGFkb3cgdGFwIHBlZXJzIG9uIFNQSTEgKHNhbWUgc2hhZG93aW5nIGFzIHNwaV9zZFxuICAgICAgICAgICAgICAgIC8vIGFib3ZlKSwgd2hpbGUgcmVwbHkgc3VwcHJlc3Npb24gYmVsb3cgaXMgc2NvcGVkIGJ5XG4gICAgICAgICAgICAgICAgLy8gcmZDc1BpbnMgYW5kIGNvdWxkIG5ldmVyIGVuZ2FnZS4gVW5yZXNvbHZlZCBmYWxscyBiYWNrXG4gICAgICAgICAgICAgICAgLy8gdG8gdGhlIGxlZ2FjeSBKUyB0YXAgcGF0aCBmb3IgdGhpcyBpbnN0YW5jZS5cbiAgICAgICAgICAgICAgICBpZiAoIXJmQ3MpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgIGNvbnN0IGV4dCA9ICh3aXRoQXNzZXRzLmV4dF9kZXZpY2VzICYmIHR5cGVvZiB3aXRoQXNzZXRzLmV4dF9kZXZpY2VzID09PSAnb2JqZWN0JylcbiAgICAgICAgICAgICAgICAgICAgPyB3aXRoQXNzZXRzLmV4dF9kZXZpY2VzIDoge307XG4gICAgICAgICAgICAgICAgZXh0LnNwaVJlZ2ZpbGVzID0gWy4uLihleHQuc3BpUmVnZmlsZXMgfHwgW10pLCBpc05yZlxuICAgICAgICAgICAgICAgICAgICA/IHsgcGVyaXBoZXJhbDogJ1NQSTEnLCBjczogcmZDcywgc2l6ZTogMzIsIGluaXQ6IHJmSW5pdE5yZiwgc3RhdHVzOiAwLCBmcmFtaW5nOiAnbnJmMjQnIH1cbiAgICAgICAgICAgICAgICAgICAgOiB7IHBlcmlwaGVyYWw6ICdTUEkxJywgY3M6IHJmQ3MsIHNpemU6IDEyOCwgaW5pdDogcmZJbml0TWZyYywgc3RhdHVzOiAwLCBmcmFtaW5nOiAwIH1dO1xuICAgICAgICAgICAgICAgIHdpdGhBc3NldHMuZXh0X2RldmljZXMgPSBleHQ7XG4gICAgICAgICAgICAgICAgcmZDc1BpbnMuYWRkKHJmQ3MpO1xuICAgICAgICAgICAgICAgICh0aGlzIGFzIGFueSkuZjRSZldhbnRlZCA9IHRydWU7XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiByZiBhdHRhY2ggbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAvLyBUSU0zIGJ1enplciB0YXAgZm9yIFBXTSBvYnNlcnZlIChQQTYgPSBUSU0zX0NIMTsgdGhlIGVuZ2luZSdzXG4gICAgICAgIC8vIGJ1enplciBkZXZpY2UgcmVhZHMgZnJlcS9kdXR5IGZyb20gdGhlIG1vZGVsZWQgdGltZXIgcmVncyDigJRcbiAgICAgICAgLy8gQ0NSMSwgc28gY2hhbm5lbC0xIHBpbnMpLiBQb2xsZWQgaW4gZHJhaW5VYXJ0T3V0IGludG8gb25QV00uXG4gICAgICAgIC8vIFJlYWQtb25seSAobm8gbW9kZWwgd3JpdGVzKTsgaW5lcnQgd2hlbiBmaXJtd2FyZSBuZXZlciBlbmFibGVzXG4gICAgICAgIC8vIHRoZSB0aW1lci5cbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGZvciAoY29uc3QgaW5zdCBvZiB0aGlzLmluc3RhbmNlcy52YWx1ZXMoKSkge1xuICAgICAgICAgICAgICAgIGlmICh0eXBlb2YgKGluc3QgYXMgYW55KT8ub25QV00gIT09ICdmdW5jdGlvbicpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgIGlmICh0eXBlb2YgKGluc3QgYXMgYW55KT8uZ2V0UFdNUGluTmFtZXMgPT09ICdmdW5jdGlvbicpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgIGNvbnN0IGV4dCA9ICh3aXRoQXNzZXRzLmV4dF9kZXZpY2VzICYmIHR5cGVvZiB3aXRoQXNzZXRzLmV4dF9kZXZpY2VzID09PSAnb2JqZWN0JylcbiAgICAgICAgICAgICAgICAgICAgPyB3aXRoQXNzZXRzLmV4dF9kZXZpY2VzIDoge307XG4gICAgICAgICAgICAgICAgaWYgKCFleHQuYnV6emVyKSBleHQuYnV6emVyID0geyB0aW06ICdUSU0zJyB9O1xuICAgICAgICAgICAgICAgIHdpdGhBc3NldHMuZXh0X2RldmljZXMgPSBleHQ7XG4gICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBidXp6ZXIgbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICBpZiAoaGFzU3BpKSB7XG4gICAgICAgICAgICBjb25zdCBiciA9IGNyZWF0ZVNQSUJyaWRnZShicmlkZ2VDdHgpO1xuICAgICAgICAgICAgbGV0IGxhc3RNcyA9IC0xZTk7XG4gICAgICAgICAgICAvLyBDUyBkaXNjb3ZlcnkgKGdlbmVyaWMpOiB0aGUgZW5naW5lIG9ubHkgZnJhbWVzIHRyYW5zZmVyc1xuICAgICAgICAgICAgLy8gYmV0d2VlbiBDUyBlZGdlcyAocGFyc2VTcGkgbmVlZHMgdGhlIGFzc2VydCB0byBlbnRlciB0aGVcbiAgICAgICAgICAgIC8vIHRyYW5zZmVyOyB3aXRob3V0IGNzIHRoZSBieXRlIHN0cmVhbSBpcyBkcm9wcGVkKS4gVHJhY2UgZWFjaFxuICAgICAgICAgICAgLy8gU1BJIHBlcmlwaGVyYWwgbW9kZWwncyBDUyBwaW4gbmV0IHRvIGl0cyBib2FyZCBwaW4gbGFiZWwuXG4gICAgICAgICAgICAvLyBPbmUgdGFwIHNwZWMgUEVSIERJU1RJTkNUIENTIHBpbiAoc2hhcmVkIGJyaWRnZSBiZWxvdyBnYXRlc1xuICAgICAgICAgICAgLy8gcGVyLWluc3RhbmNlIGJ5IGl0cyBvd24gQ1MgbGV2ZWwpOiB0aGUgcHJldmlvdXMgc2luZ2xldG9uXG4gICAgICAgICAgICAvLyBzcGVjIGZyYW1lZCBvbmx5IHRoZSBmaXJzdCBkZXZpY2UncyB3aW5kb3csIHN0YXJ2aW5nIGV2ZXJ5XG4gICAgICAgICAgICAvLyBvdGhlciBTUEkgZGV2aWNlIG9uIHRoZSBidXMgKEY0IHN3ZWVwIHNwaTEvc3BpMiBiYXRjaGVzOlxuICAgICAgICAgICAgLy8gTm9raWEvSUxJL1NUNzczNS9lUGFwZXIgcmVjZWl2ZWQgfm5vdGhpbmcpLlxuICAgICAgICAgICAgY29uc3QgY3NQaW5zOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICBmb3IgKGNvbnN0IGluc3Qgb2YgdGhpcy5pbnN0YW5jZXMudmFsdWVzKCkpIHtcbiAgICAgICAgICAgICAgICAgICAgaWYgKHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5vblNQSUJ5dGUgIT09ICdmdW5jdGlvbidcbiAgICAgICAgICAgICAgICAgICAgICAgICYmIHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5vblNQSUJ5dGVFeGNoYW5nZSAhPT0gJ2Z1bmN0aW9uJykgY29udGludWU7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHBpbnM6IHN0cmluZ1tdID0gW107XG4gICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBwID0gKGluc3QgYXMgYW55KT8ucGlucztcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmIChwICYmIHR5cGVvZiBwID09PSAnb2JqZWN0JykgcGlucy5wdXNoKC4uLk9iamVjdC5rZXlzKHApKTtcbiAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IGNhbmRzID0gcGlucy5maWx0ZXIoKHApID0+IC9eKENTfENTTnxOU1N8U1N8U1RFfFNDRSkkL2kudGVzdChTdHJpbmcocCB8fCAnJykudHJpbSgpKSk7XG4gICAgICAgICAgICAgICAgICAgIGxldCBmb3VuZDogc3RyaW5nIHwgbnVsbCA9IG51bGw7XG4gICAgICAgICAgICAgICAgICAgIGZvciAoY29uc3QgY3Agb2YgWy4uLmNhbmRzLCAnQ1MnLCAnQ1NOJywgJ1NDRSddKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IG5ldCA9ICh0aGlzIGFzIGFueSkucGluVG9OZXQ/LmdldD8uKGAkeyhpbnN0IGFzIGFueSk/LmlkfToke2NwfWApO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChuZXQgPT09IHVuZGVmaW5lZCkgY29udGludWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChjb25zdCBbbm9kZSwgbmV0SWRdIG9mICh0aGlzIGFzIGFueSkucGluVG9OZXQpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKG5ldElkICE9PSBuZXQpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBzZXAgPSBub2RlLmluZGV4T2YoJzonKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHNlcCA8IDApIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAobm9kZS5zbGljZSgwLCBzZXApICE9PSB0aGlzLmJvYXJkSWQpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBmb3VuZCA9IG5vZGUuc2xpY2Uoc2VwICsgMSkudG9VcHBlckNhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoZm91bmQpIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIGlmIChmb3VuZCAmJiAhY3NQaW5zLmluY2x1ZGVzKGZvdW5kKSkgY3NQaW5zLnB1c2goZm91bmQpO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBkaXNjb3ZlcnkgbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAgICAgY29uc3Qgc3BpSGFuZGxlcnMgPSB7XG4gICAgICAgICAgICAgICAgb25UcmFuc2ZlcjogKF9jaDogc3RyaW5nLCBfdHg6IG51bWJlcltdLCBfcng6IG51bWJlcltdKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgIC8vIEZyYW1lIGNsb3NlIG9ubHk6IGJ5dGVzIGFscmVhZHkgZmxvd2VkIHBlci1ieXRlXG4gICAgICAgICAgICAgICAgICAgIC8vIHRocm91Z2ggb25CeXRlIGJlbG93IChzaW5nbGUgZmVlZCwgbm8gZG91YmxpbmcpLlxuICAgICAgICAgICAgICAgICAgICB2b2lkIF9jaDsgdm9pZCBfdHg7IHZvaWQgX3J4O1xuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3Qgbm93TXMgPSB0aGlzLmdldFNpbXVsYXRlZFRpbWVNcygpO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKG5vd01zIC0gbGFzdE1zID4gMi4wKSB7IHRyeSB7IGJyLmZyYW1lKHRydWUpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH0gfVxuICAgICAgICAgICAgICAgICAgICAgICAgbGFzdE1zID0gbm93TXM7XG4gICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiB0cmFuc2ZlciBuZXZlciBicmVha3MgdGhlIHRpY2sgKi8gfVxuICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgICAgb25CeXRlOiAoY2g6IHN0cmluZywgYnl0ZTogbnVtYmVyLCByZXNwb25kOiAoYjogbnVtYmVyKSA9PiB2b2lkKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgIHZvaWQgY2g7XG4gICAgICAgICAgICAgICAgICAgIC8vIEZ1bGwtZHVwbGV4IHBlciBieXRlOiBicmlkZ2UgZmVlZHMgdGhlIG1vZGVsIGFuZCB0aGVcbiAgICAgICAgICAgICAgICAgICAgLy8gbW9kZWwncyBNSVNPIHJlc3BvbnNlIGNsb2NrcyBiYWNrIHRvIHRoZSBtYXN0ZXIuXG4gICAgICAgICAgICAgICAgICAgIC8vIEFsc28gYXJtcyBzbWFsbC1xdWFudGEgc3RlcHBpbmcgKHNlZSBzdGVwQnVkZ2V0KSBzb1xuICAgICAgICAgICAgICAgICAgICAvLyBkcmFpbnMgaW50ZXJsZWF2ZSBtaWQtdHJhbnNhY3Rpb24gZm9yIE1JU08gdGltaW5nLlxuICAgICAgICAgICAgICAgICAgICAvLyBNb2RlbC1vd25lZCBTRCBieXBhc3M6IHRoZSBlbmdpbmUncyBzcGlfc2QgYW5zd2Vyc1xuICAgICAgICAgICAgICAgICAgICAvLyBzeW5jaHJvbm91c2x5IGluLXRyYW5zZmVyOyBhIEpTIHJlc3BvbmQoKSB3b3VsZCBsYW5kXG4gICAgICAgICAgICAgICAgICAgIC8vIG9uZSB0cmFuc2ZlciBsYXRlIGFuZCBwb2lzb24gdGhlIG5leHQgdHJhbnNhY3Rpb24sXG4gICAgICAgICAgICAgICAgICAgIC8vIHNvIHRoZSBicmlkZ2UgZmVlZHMgdGVsZW1ldHJ5IG9ubHkgKG5vIHJlcGx5KS5cbiAgICAgICAgICAgICAgICAgICAgLy8gR2F0ZWQgb24gY29uZmlybWVkIGF0dGFjaCAoc2RNb2RlbExpdmUpIOKAlCB1bmNvbmZpcm1lZFxuICAgICAgICAgICAgICAgICAgICAvLyBrZWVwcyB0aGUgbGVnYWN5IEpTIHBhdGggKGRlZ3JhZGVkLCBuZXZlciBhIGhhbmcpLlxuICAgICAgICAgICAgICAgICAgICB0cnkgeyAodGhpcyBhcyBhbnkpLmY0U3BpSG90ID0gNDsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCByID0gYnIuZXhjaGFuZ2UoTnVtYmVyKGJ5dGUpICYgMHhmZiwgMCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBsaXZlID0gKHRoaXMgYXMgYW55KS5zZE1vZGVsTGl2ZSA9PT0gdHJ1ZVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICYmICh0aGlzIGFzIGFueSkuc2RNb2RlbFdhbnRlZCA9PT0gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmICghbGl2ZSkgeyB0cnkgeyByZXNwb25kKHIgJiAweGZmKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH1cbiAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGJ5dGUgbmV2ZXIgYnJlYWtzIHRoZSB0aWNrICovIH1cbiAgICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgfTtcbiAgICAgICAgICAgIHRyeSB7ICh0aGlzIGFzIGFueSkuZjRTcGlGaW5lID0gdHJ1ZTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICB3aXRoQXNzZXRzLnNwaSA9IChjc1BpbnMubGVuZ3RoID8gY3NQaW5zLnNsaWNlKDAsIDgpIDogW251bGxdKS5tYXAoKGNzUGluKSA9PiAoe1xuICAgICAgICAgICAgICAgIHBlcmlwaGVyYWw6ICdTUEkxJyxcbiAgICAgICAgICAgICAgICAuLi4oY3NQaW4gPyB7IGNzOiBjc1BpbiB9IDoge30pLFxuICAgICAgICAgICAgICAgIG9uVHJhbnNmZXI6IHNwaUhhbmRsZXJzLm9uVHJhbnNmZXIsXG4gICAgICAgICAgICAgICAgLy8gQjcgYWRhcHRhdGlvbiB2cyBwYXRjaCB0ZXh0OiBgdGhpc2Agbm90IGBzZWxmYCDigJQgYnVpbGRCdXNTcGVjc1xuICAgICAgICAgICAgICAgIC8vIGlzIGEgY2xhc3MgbWV0aG9kIHdpdGggbm8gYHNlbGZgIGJpbmRpbmcgKHZlcmJhdGltIHNlbGYgd291bGRcbiAgICAgICAgICAgICAgICAvLyBSZWZlcmVuY2VFcnJvciBvdXRzaWRlIHRoZSB0cnkgb24gZXZlcnkgYnl0ZSkuXG4gICAgICAgICAgICAgICAgb25CeXRlOiAoY2g6IHN0cmluZywgYnl0ZTogbnVtYmVyLCByZXNwb25kOiAoYjogbnVtYmVyKSA9PiB2b2lkKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgIC8vIFJlZ2lzdGVyLWZpbGUtb3duZWQgQ1Mgd2luZG93IChOUkYyNC9NRlJDNTIyKTpcbiAgICAgICAgICAgICAgICAgICAgLy8gdGhlIGVuZ2luZSBkZXZpY2UgYW5zd2VycyBzeW5jaHJvbm91c2x5XG4gICAgICAgICAgICAgICAgICAgIC8vIGluLXRyYW5zZmVyOyBhIEpTIHJlc3BvbmQoKSB3b3VsZCBsYW5kIG9uZVxuICAgICAgICAgICAgICAgICAgICAvLyB0cmFuc2ZlciBsYXRlIGFuZCBwb2lzb24gdGhlIG5leHQgcmVhZGJhY2tcbiAgICAgICAgICAgICAgICAgICAgLy8gKHNwaV9zZCBwYXR0ZXJuKS4gR2F0ZWQgb24gY29uZmlybWVkIGF0dGFjaFxuICAgICAgICAgICAgICAgICAgICAvLyAoZjRSZkxpdmUpICsgYSBkaXNjb3ZlcmVkIHJlZ2ZpbGUgQ1MgcGluIOKAlFxuICAgICAgICAgICAgICAgICAgICAvLyB1bmNvbmZpcm1lZCBrZWVwcyB0aGUgbGVnYWN5IEpTIHBhdGguXG4gICAgICAgICAgICAgICAgICAgIGlmICgodGhpcyBhcyBhbnkpLmY0UmZMaXZlID09PSB0cnVlICYmICh0aGlzIGFzIGFueSkuZjRSZldhbnRlZCA9PT0gdHJ1ZVxuICAgICAgICAgICAgICAgICAgICAgICAgJiYgY3NQaW4gJiYgcmZDc1BpbnMuaGFzKGNzUGluKSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgYnIuZXhjaGFuZ2UoTnVtYmVyKGJ5dGUpICYgMHhmZiwgMCk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgKHRoaXMgYXMgYW55KS5mNFNwaUhvdCA9IDQ7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIHNwaUhhbmRsZXJzLm9uQnl0ZShjaCwgYnl0ZSwgcmVzcG9uZCk7XG4gICAgICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIH0pKTtcbiAgICAgICAgfVxuICAgIH1cblxuICAgIC8qKiBGU01DIEJBTksxIDgwODAtZGV2aWNlIGhhbmRsZXIgKGNyZWF0ZS10aW1lIHRhcCk6IGRlY29kZXMgUlNcbiAgICAgKiAgZnJvbSBvZmZzZXQgYml0IDE3LCBjb2xsZWN0cyBwb3N0LVJBTVdSIHBpeGVscyAoY2FwIDY0KSwgYW5zd2Vyc1xuICAgICAqICBSRERJRCByZWFkcyB3aXRoIDB4OTM0MS4gUmVhZCBhbnN3ZXJzIGFyZSBwdXNoZWQgaW4gZXZlbnQgb3JkZXIuICovXG4gICAgcHJpdmF0ZSBmc21jSGFuZGxlcihldmVudHM6IGFueSwgcHVzaDogYW55KTogdm9pZCB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgICBjb25zdCBzdDogYW55ID0gKCh0aGlzIGFzIGFueSkuZjRGc21jID0gKHRoaXMgYXMgYW55KS5mNEZzbWMgfHwgeyBsYXN0Q21kOiAtMSwgcGl4ZWxzOiBbXSBhcyBudW1iZXJbXSwgcHVzaGVkOiBmYWxzZSB9KTtcbiAgICAgICAgICAgIC8vIEV2ZW50cyBhcnJpdmUgYXMgYSBmbGF0IFtoZHIsIHZhbHVlXSB3b3JkIHN0cmVhbSDigJQgYSBwbGFpblxuICAgICAgICAgICAgLy8gQXJyYXkgb3IgYSBVaW50MzJBcnJheSBmcm9tIHRoZSB3YXNtIGJpbmRnZW4gZWRnZS5cbiAgICAgICAgICAgIGxldCBldjogbnVtYmVyW107XG4gICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgIGV2ID0gQXJyYXkuaXNBcnJheShldmVudHMpID8gKGV2ZW50cyBhcyBudW1iZXJbXSkgOiBBcnJheS5mcm9tKChldmVudHMgfHwgW10pIGFzIEFycmF5TGlrZTxudW1iZXI+KTtcbiAgICAgICAgICAgIH0gY2F0Y2ggeyBldiA9IFtdOyB9XG4gICAgICAgICAgICBjb25zdCBhbnN3ZXJzOiBudW1iZXJbXSA9IFtdO1xuICAgICAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgKyAxIDwgZXYubGVuZ3RoOyBpICs9IDIpIHtcbiAgICAgICAgICAgICAgICBjb25zdCBoZHIgPSBOdW1iZXIoZXZbaV0pID4+PiAwO1xuICAgICAgICAgICAgICAgIGNvbnN0IHZhbCA9IE51bWJlcihldltpICsgMV0pICYgMHhmZmZmO1xuICAgICAgICAgICAgICAgIGNvbnN0IHdyaXRlID0gKChoZHIgPj4+IDMxKSAmIDEpID09PSAxO1xuICAgICAgICAgICAgICAgIGNvbnN0IG9mZiA9IGhkciAmIDB4M2ZmZmZmZmY7XG4gICAgICAgICAgICAgICAgaWYgKHdyaXRlKSB7XG4gICAgICAgICAgICAgICAgICAgIGlmIChvZmYgJiAoMSA8PCAxNykpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmIChzdC5sYXN0Q21kID09PSAweDJjICYmIHN0LnBpeGVscy5sZW5ndGggPCA2NCkgc3QucGl4ZWxzLnB1c2godmFsKTtcbiAgICAgICAgICAgICAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIHN0Lmxhc3RDbWQgPSB2YWw7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgICAgICAgICBhbnN3ZXJzLnB1c2goc3QubGFzdENtZCA9PT0gMHgwNCA/IDB4OTM0MSA6IDB4MDAwMCk7XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgaWYgKGFuc3dlcnMubGVuZ3RoICYmIHR5cGVvZiBwdXNoID09PSAnZnVuY3Rpb24nKSB7XG4gICAgICAgICAgICAgICAgdHJ5IHsgcHVzaChhbnN3ZXJzKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBoYW5kbGVyIG5ldmVyIGJyZWFrcyBzdGVwcGluZyAqLyB9XG4gICAgfVxuXG4gICAgLy8gLS0tLSBGNCBvbmUtd2lyZSAoREhUMjIvRFMxOEIyMCkgZmluZSBzdGVwcGluZyAoUDQgcG9ydCkgLS0tLVxuICAgIC8vIFBvcnQgb2YgdGhlIEYxIGRodEZpbmVFbmdhZ2VkL3N0ZXBEaHRGaW5lL2RodFBvbGxJbnB1dCBkZXNpZ25cbiAgICAvLyAoc3RtMzJmMS1ydW5uZXIudHMgMTA2OC0xMTgwICsgMTI0Ni0xMzEwKSwgYWRhcHRlZDogRjQgR1BJT0EgYmFzZVxuICAgIC8vIGlzIDB4NDAwMjAwMDAgKCtwb3J0KjB4NDAwKSwgZGlyZWN0aW9uIGZyb20gTU9ERVIgQCsweDAwICgyXG4gICAgLy8gYml0cy9waW47IG91dHB1dCBpZmYgZmllbGQgIT0gMDApOyBwZXJpcGhSZWFkIGV4aXN0cyBvbiB0aGUgRjRcbiAgICAvLyBmYWNhZGU7IGFjY291bnRpbmcgbWlycm9ycyB0aGUgU1BJLWhvdCA1MTItaW5zdHIgc2xpY2VzLiBBZGRpdGl2ZTtcbiAgICAvLyBpZGxlIGNvc3QgaXMgb25lIGluc3RhbmNlIHNjYW4gcGVyIHRpY2sgd2hlbiBubyBESFQgaXMgcHJlc2VudC5cbiAgICAvKiogQm9hcmQgc3RlcHMgcGVyIG1pY3Jvc2Vjb25kOiBGNCBjb3JlIGNsb2NrIHBlciBjaGlwLiAqL1xuICAgIHByb3RlY3RlZCBvdmVycmlkZSBjeWNsZXNQZXJNaWNyb3NlY29uZCgpOiBudW1iZXIge1xuICAgICAgICB0cnkge1xuICAgICAgICAgICAgY29uc3QgYyA9IFN0cmluZygodGhpcyBhcyBhbnkpLmNoaXAgfHwgJycpLnRvTG93ZXJDYXNlKCk7XG4gICAgICAgICAgICAvLyBESVNDT19GNDI5WkkgQXJkdWlubyBkZWZhdWx0IGNsb2NrIGlzIDcyTUh6LCBOT1QgdGhlIDE4ME1IelxuICAgICAgICAgICAgLy8gc2lsaWNvbiBtYXg6IHZhcmlhbnQgU3lzdGVtQ2xvY2tfQ29uZmlnIHVzZXMgSFNFICg4TUh6XG4gICAgICAgICAgICAvLyBIU0VfVkFMVUUgZGVmYXVsdCkgUExMTT00IFBMTE49NzIgUExMUD0yIC0+IFNZU0NMSyA3Mk1IelxuICAgICAgICAgICAgLy8gKGd1ZXN0IFN5c3RlbUNvcmVDbG9jayBwcm9iZSA9IDcyMDAwMDAwLCBkZWxheSgxKSA9IH43MktcbiAgICAgICAgICAgIC8vIGluc3QpLiBBdCAxODAgZXZlcnkgdXMtc2NhbGVkIG9uZS13aXJlIG1vZGVsIChESFQyMiB3YWtlXG4gICAgICAgICAgICAvLyB0aHJlc2hvbGQsIEhDLVNSMDQgZWNobywgRFMxOEIyMCBzbG90cykgd2FzIDIuNXggb2ZmLlxuICAgICAgICAgICAgaWYgKGMuaW5jbHVkZXMoJzQyOScpKSByZXR1cm4gNzI7XG4gICAgICAgICAgICBpZiAoYy5pbmNsdWRlcygnNDAxJykpIHJldHVybiA4NDtcbiAgICAgICAgICAgIGlmIChjLmluY2x1ZGVzKCc0MTEnKSkgcmV0dXJuIDEwMDtcbiAgICAgICAgICAgIHJldHVybiAxNjg7XG4gICAgICAgIH0gY2F0Y2ggeyByZXR1cm4gMTY4OyB9XG4gICAgfVxuXG4gICAgLyoqIFRydWUgd2hpbGUgYW55IERIVC0yMiBjb21wb25lbnQgaGFzIGFuIGFjdGl2ZSB0cmFuc2FjdGlvblxuICAgICAqIChXQUtFIG5lZ290aWF0aW9uLCBBQ0ssIG9yIGJpdCBzZW5kKS4gVGhlIG1vZGVsIGV4cG9zZXNcbiAgICAgKiBpc1RyYW5zYWN0aW9uQWN0aXZlKCk7IGFueXRoaW5nIGVsc2UgbmV2ZXIgZW5nYWdlcy4gKi9cbiAgICBwcml2YXRlIGRodEZpbmVFbmdhZ2VkKCk6IGJvb2xlYW4ge1xuICAgICAgICB0cnkge1xuICAgICAgICAgICAgLy8gUGVyLWJvb3QgcHJlc2VuY2UgY2FjaGUgKGY0RGh0UHJlc2VudCk6IG5vIG9uZS13aXJlIG1vZGVsIG9uXG4gICAgICAgICAgICAvLyB0aGUgYm9hcmQgbWVhbnMgbm8gdHJhbnNhY3Rpb24gY2FuIGV2ZXIgYmUgYWN0aXZlIOKAlCBza2lwIHRoZVxuICAgICAgICAgICAgLy8gaW5zdGFuY2Ugc2NhbiAodGhpcyBnYXRlIGFsc28gcnVucyBwZXIgU1BJLWhvdCBzbGljZSkuXG4gICAgICAgICAgICBpZiAoKHRoaXMgYXMgYW55KS5mNERodFByZXNlbnQgPT09IGZhbHNlKSByZXR1cm4gZmFsc2U7XG4gICAgICAgICAgICBmb3IgKGNvbnN0IGluc3Qgb2YgdGhpcy5pbnN0YW5jZXMudmFsdWVzKCkpIHtcbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBpZiAodHlwZW9mIChpbnN0IGFzIGFueSk/LmlzVHJhbnNhY3Rpb25BY3RpdmUgPT09ICdmdW5jdGlvbidcbiAgICAgICAgICAgICAgICAgICAgICAgICYmIChpbnN0IGFzIGFueSkuaXNUcmFuc2FjdGlvbkFjdGl2ZSgpKSByZXR1cm4gdHJ1ZTtcbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyoga2VlcCBzY2FubmluZyAqLyB9XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBnYXRlIG5ldmVyIGJyZWFrcyBzdGVwcGluZyAqLyB9XG4gICAgICAgIHJldHVybiBmYWxzZTtcbiAgICB9XG5cbiAgICAvKiogVW5pZmllZCBmaW5lLXN0ZXBwaW5nIGdhdGU6IHdoaWxlIHRpbWluZy1zZW5zaXRpdmUgbW9kZWxzIGFyZSBvblxuICAgICAqICB0aGUgYm9hcmQgKEkyQy9TUEkgdGFwcywgUFdNUHJvdG9jb2wsIE9uZVdpcmUsIE5lb1BpeGVsLCBVU0IgaG9zdCksXG4gICAgICogIGNvYXJzZSBTeXNUaWNrLXNpemVkIHNsaWNlcyBxdWFudGl6ZSBldmVyeXRoaW5nIHRoZSBmYWNhZGUgZHJhaW5zXG4gICAgICogIHBlciBleGVjdXRlKCkgY2FsbCDigJQgSTJDL1NQSSByZWFkIGZpbGxzIGxhbmQgYSB0cmFuc2FjdGlvbiBsYXRlXG4gICAgICogIChzaGlmdC1ieS1vbmUgcmVhZHMpLCBEQy9DUyBzYW1wbGVzIGFsaWFzLCBzdWItbXMgcHVsc2VzIChUTTE2MzdcbiAgICAgKiAgaGFsZi1iaXRzLCBIQy1TUjA0IGVjaG8sIERTMThCMjAgc2xvdHMsIHNlcnZvIHB1bHNlcykgdmFuaXNoLlxuICAgICAqICBQcmVzZW5jZSBpcyBjYWNoZWQgcGVyIGJvb3QgKGY0RmluZVByZXNlbnQsIGNvbXB1dGVkIGluXG4gICAgICogIGxvYWRGaXJtd2FyZSdzIHNpbmsgc2NhbiArIHRhcC1zcGVjIGZsYWdzKTsgdGhlIGV4ZWN1dGUgd3JhcHBlclxuICAgICAqICB0aGVuIHNsaWNlcyBhdCA1MTIgaW5zdHIgKDY0IGZvciBOZW9QaXhlbCBiaXRiYW5nKSB2aWFcbiAgICAgKiAgc3RlcERodEZpbmUuIE1lYXN1cmVkIGNvc3Q6IH4zeCB3YWxsIG9uIGFmZmVjdGVkIGNpcmN1aXRzIG9ubHkuICovXG4gICAgcHJpdmF0ZSBmNEZpbmVFbmdhZ2VkKCk6IGJvb2xlYW4ge1xuICAgICAgICB0cnkgeyByZXR1cm4gKHRoaXMgYXMgYW55KS5mNEZpbmVQcmVzZW50ID09PSB0cnVlOyB9IGNhdGNoIHsgcmV0dXJuIGZhbHNlOyB9XG4gICAgfVxuXG4gICAgLyoqIFRydWUgd2hpbGUgYW55IG9uZS13aXJlIG1vZGVsIGlzIG9uIHRoZSBib2FyZCAoZXZlbiBpZGxlKS5cbiAgICAgKiBHYXRlcyBjb2Fyc2UgY2h1bmtpbmcgZm9yIG1pZC10aWNrIFdBS0UgZGV0ZWN0aW9uOyB0aGUgZmluZSBnYXRlXG4gICAgICogYWJvdmUgZGVjaWRlcyBzbGljaW5nLiAqL1xuICAgIHByaXZhdGUgZGh0UHJlc2VudCgpOiBib29sZWFuIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IGNhY2hlZCA9ICh0aGlzIGFzIGFueSkuZjREaHRQcmVzZW50O1xuICAgICAgICAgICAgaWYgKGNhY2hlZCA9PT0gdHJ1ZSkgcmV0dXJuIHRydWU7XG4gICAgICAgICAgICBpZiAoY2FjaGVkID09PSBmYWxzZSkgcmV0dXJuIGZhbHNlO1xuICAgICAgICB9IGNhdGNoIHsgLyogZmFsbCB0aHJvdWdoIHRvIHRoZSBsaXZlIHNjYW4gKi8gfVxuICAgICAgICB0cnkge1xuICAgICAgICAgICAgZm9yIChjb25zdCBpbnN0IG9mIHRoaXMuaW5zdGFuY2VzLnZhbHVlcygpKSB7XG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgaWYgKHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5pc1RyYW5zYWN0aW9uQWN0aXZlID09PSAnZnVuY3Rpb24nKSByZXR1cm4gdHJ1ZTtcbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyoga2VlcCBzY2FubmluZyAqLyB9XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBnYXRlIG5ldmVyIGJyZWFrcyBzdGVwcGluZyAqLyB9XG4gICAgICAgIHJldHVybiBmYWxzZTtcbiAgICB9XG5cbiAgICAvKiogRmluZSBzdGVwcGluZyBmb3IgREhUIHRyYW5zYWN0aW9uczogNTEyLWluc3RyIHNsaWNlcyB3aXRoXG4gICAgICogcGVyLXNsaWNlIHNjaGVkdWxlciBkcmFpbiArIEdQSU8gcG9sbCwgc28gcmVsZWFzZSBkZXRlY3Rpb24gYW5kXG4gICAgICogdGhlIG1vZGVsJ3MgQUNLIHNjaGVkdWxlIG1lZXQgdGhlIGZpcm13YXJlJ3MgYml0IHJlYWRzIGluIHRoZVxuICAgICAqIHNhbWUgc2xvdCBpbnN0ZWFkIG9mIHF1YW50aXppbmcgdG8gd2hvbGUtdGljayBiYXRjaGVzLlxuICAgICAqIERpc2NpcGxpbmUgbWlycm9ycyBGMSAocmV0aXJlZERlbHRhKTogdGhlIGZhY2FkZSByZXBvcnRzIHRoZVxuICAgICAqIENVTVVMQVRJVkUgaW5zdENvdW50ICh2ZXJpZmllZCBpbiB0aGUgdmVuZG9yZWQgZW5naW5lIOKAlFxuICAgICAqIGVtdWxhdG9yLmpzIGFjY3VtdWxhdGVzIGBpbnN0Q291bnQgKz0gY2AsIHplcm9lZCBvbmx5IG9uIHJlc2V0KSxcbiAgICAgKiBzbyBkZXJpdmUgcGVyLXNsaWNlIGRlbHRhcyB2aWEgZjREZWx0YTsgYWR2YW5jZSBzaW1DeWNsZUNvdW50XG4gICAgICogcGVyIHNsaWNlIHNvIHRoZSBzY2hlZHVsZXIgZG9tYWluIG1hdGNoZXMgZmlybXdhcmUgdGltaW5nIDE6MSxcbiAgICAgKiB0aGVuIHJldHVybiB+MCBzbyB0aGUgYmFzZSBydW5Mb29wIGFkZHMgb25seSBpdHMgKzEgZmxvb3JcbiAgICAgKiBpbnN0ZWFkIG9mIGRvdWJsZS1jb3VudGluZyB0aGUgYnVkZ2V0LiAqL1xuICAgIHByaXZhdGUgc3RlcERodEZpbmUoYnVkZ2V0OiBudW1iZXIsIHNsaWNlID0gNTEyKTogbnVtYmVyIHtcbiAgICAgICAgY29uc3QgbWN1ID0gKHRoaXMgYXMgYW55KS5tY3U7XG4gICAgICAgIGlmICghbWN1KSByZXR1cm4gMDtcbiAgICAgICAgbGV0IHJlbWFpbmluZyA9IE1hdGgubWF4KDEsIE1hdGguZmxvb3IoYnVkZ2V0KSk7XG4gICAgICAgIGxldCBndWFyZCA9IDA7XG4gICAgICAgIGNvbnN0IG1heFNsaWNlcyA9IDQwOTY7XG4gICAgICAgIHdoaWxlIChyZW1haW5pbmcgPiAwICYmIGd1YXJkKysgPCBtYXhTbGljZXMpIHtcbiAgICAgICAgICAgIGNvbnN0IHMgPSBNYXRoLm1pbihzbGljZSwgcmVtYWluaW5nKTtcbiAgICAgICAgICAgIGxldCByOiBhbnkgPSBudWxsO1xuICAgICAgICAgICAgdHJ5IHsgciA9IG1jdS5leGVjdXRlKHMpOyB9IGNhdGNoIHsgYnJlYWs7IH1cbiAgICAgICAgICAgIC8vIERlbHRhIGRpc2NpcGxpbmUgKHNlZSBmNERlbHRhKTogaW5zdENvdW50IGlzIGN1bXVsYXRpdmUg4oCUXG4gICAgICAgICAgICAvLyBhZGRpbmcgaXQgcmF3IHBlciBzbGljZSB3b3VsZCBpbmZsYXRlIHNpbUN5Y2xlQ291bnRcbiAgICAgICAgICAgIC8vIHF1YWRyYXRpY2FsbHkgYW5kIGJyZWFrIGV2ZXJ5IHN0ZXAtZG9tYWluIGRlbGF5LlxuICAgICAgICAgICAgY29uc3QgZCA9IHRoaXMuZjREZWx0YShOdW1iZXIocj8uaW5zdENvdW50KSwgcyk7XG4gICAgICAgICAgICB0cnkgeyAodGhpcyBhcyBhbnkpLnNpbUN5Y2xlQ291bnQgKz0gZDsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICB0cnkgeyAodGhpcyBhcyBhbnkpLmRyYWluRHVlQ2FsbGJhY2tzKCk7IH0gY2F0Y2ggeyAvKiBzY2hlZHVsZXIgbmV2ZXIgYnJlYWtzIHRoZSB0aWNrICovIH1cbiAgICAgICAgICAgIHRyeSB7ICh0aGlzIGFzIGFueSkucG9sbEdwaW9CaWRpcmVjdGlvbmFsKCk7IH0gY2F0Y2ggeyAvKiBwb2xsIG5ldmVyIGJyZWFrcyB0aGUgdGljayAqLyB9XG4gICAgICAgICAgICByZW1haW5pbmcgLT0gcztcbiAgICAgICAgICAgIGlmIChyPy5zdG9wcGVkKSBicmVhaztcbiAgICAgICAgfVxuICAgICAgICBpZiAocmVtYWluaW5nID4gMCAmJiBndWFyZCA+PSBtYXhTbGljZXMpIHtcbiAgICAgICAgICAgIC8vIFVucmVhY2hhYmxlIGluIHByYWN0aWNlIChidWRnZXRzIGNhcCBhdCAxTSA8IDQwOTYgc2xpY2VzKTtcbiAgICAgICAgICAgIC8vIHN0aWxsIGRpZmZlcmVuY2UgdGhyb3VnaCBmNERlbHRhIHNvIHRoZSByZWJhc2UgY3Vyc29yIHN0YXlzXG4gICAgICAgICAgICAvLyBjb250aW51b3VzIChGMSBmYWxsYmFjayBwYXJpdHkg4oCUIG5vIHNpbUN5Y2xlQ291bnQgYWRkIHRoZXJlKS5cbiAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgY29uc3QgcjMgPSBtY3UuZXhlY3V0ZShyZW1haW5pbmcpO1xuICAgICAgICAgICAgICAgIHRoaXMuZjREZWx0YShOdW1iZXIocjM/Lmluc3RDb3VudCksIHJlbWFpbmluZyk7XG4gICAgICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgfVxuICAgICAgICByZXR1cm4gMDtcbiAgICB9XG5cbiAgICAvKiogU3lzVGljay1wYWNlZCBjb2Fyc2UgY2h1bmtpbmcgKHBhY2UgYnJlYWt0aHJvdWdoIDIwMjYtMTAtMTApLlxuICAgICAqICBUaGUgbW9kZWwgZGVsaXZlcnMgYXQgbW9zdCBPTkUgU3lzVGljayBJU1IgcGVyIGV4ZWN1dGUoKSBjYWxsXG4gICAgICogIChudmljIG1heWJlX3NldF9zeXN0aWNrX2ludHJfcGVuZGluZyBzZXRzIGEgc2luZ2xlIHBlbmRpbmcgYml0IHBlclxuICAgICAqICBzeXN0ZW0gdGljazsgSU5TVFJVQ1RJT05fQ09VTlQgb25seSBkZWNpZGVzICp3aGV0aGVyKiBpdCBmaXJlcykuXG4gICAgICogIE9uZSB+MU0taW5zdHIgY2FsbCBwZXIgOG1zIHRpY2sgY2FwcGVkIGd1ZXN0IHRpbWUgYXQgfjQ5IElTUnMvc1xuICAgICAqICB3YWxsIG5vIG1hdHRlciBob3cgZmFzdCB0aGUgY29yZSByYW4gKG1lYXN1cmVkOiA0NSBndWVzdC1tcy9zIGF0XG4gICAgICogIDgxIE1JUFMgaW4tZXhlY3V0ZSkg4oCUIGFuZCB0aGUgTE9BRCBkaXZpZGVyIGNvdWxkIG5ldmVyIGhlbHAgKG9uZVxuICAgICAqICBwZW5kaW5nIGJpdCBwZXIgY2FsbCBlaXRoZXIgd2F5OiBwcm92ZW4gaW5lcnQpLiBTcGxpdHRpbmcgdGhlIHNhbWVcbiAgICAgKiAgYnVkZ2V0IGludG8gfkxPQUQtc2l6ZWQgc2xpY2VzIGdpdmVzIGVhY2ggc2xpY2UgaXRzIG93biBTeXNUaWNrOlxuICAgICAqICBpZGVudGljYWwgaW5zdHJ1Y3Rpb25zIHJldGlyZWQsIE7DlyB0aGUgZ3Vlc3QtbXMgcmF0ZSwgfjEwwrVzIG9mXG4gICAgICogIGZhY2FkZSBvdmVyaGVhZCBwZXIgZXh0cmEgc2xpY2UuIFNsaWNlIHRyYWNrcyB0aGUgbGl2ZSBMT0FEXG4gICAgICogICgrNjQgbWFyZ2luOyB0aGUgc3RyaWN0IGBkZWx0YSA+IHBlcmlvZGAgbmVlZHMgaXQpIHNvIGd1ZXN0XG4gICAgICogIHJlY29uZmlndXJhdGlvbiBhbmQgdGhlIHRpY2tNSHogcmV3cml0ZSBzdGF5IGNvcnJlY3Q7IGNsYW1wZWQgdG9cbiAgICAgKiAga2VlcCBjYWxsIGNvdW50cyBzYW5lLiBSZXR1cm5zIHRoZSBzdW1tZWQgZGVsdGEgKGJhc2UgYWRkcyBpdCBvbmNlLFxuICAgICAqICBleGFjdGx5IGxpa2UgdGhlIG9sZCBzaW5nbGUtY2FsbCBwYXRoKS4gKi9cbiAgICBwcml2YXRlIHN0ZXBDb2Fyc2VDaHVua2VkKHRvdGFsOiBudW1iZXIpOiBudW1iZXIge1xuICAgICAgICBjb25zdCBtY3UgPSAodGhpcyBhcyBhbnkpLm1jdTtcbiAgICAgICAgaWYgKCFtY3UpIHJldHVybiAwO1xuICAgICAgICBsZXQgc2xpY2UgPSAyMDAwMDA7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgICBjb25zdCBlbXUgPSAodGhpcyBhcyBhbnkpLm1jdTtcbiAgICAgICAgICAgIGlmIChlbXUgJiYgdHlwZW9mIGVtdS5wZXJpcGhSZWFkID09PSAnZnVuY3Rpb24nKSB7XG4gICAgICAgICAgICAgICAgY29uc3QgY3NyID0gZW11LnBlcmlwaFJlYWQoMHhFMDAwRTAxMCwgNCkgPj4+IDA7XG4gICAgICAgICAgICAgICAgY29uc3QgbG9hZCA9IGVtdS5wZXJpcGhSZWFkKDB4RTAwMEUwMTQsIDQpID4+PiAwO1xuICAgICAgICAgICAgICAgIGlmICgoY3NyICYgMSkgJiYgKGxvYWQgJiAweGZmZmZmZikgPiAwKSB7XG4gICAgICAgICAgICAgICAgICAgIC8vICs2NCBjb3ZlcnMgdGhlIHN0cmljdCBgZGVsdGEgPiBwZXJpb2RgIHdpdGggcm9vbSBmb3JcbiAgICAgICAgICAgICAgICAgICAgLy8gc2hvcnQgc2xpY2VzOyBhIHNob3J0IHNsaWNlIChXRkkvZmF1bHQpIG9ubHkgc2hpZnRzXG4gICAgICAgICAgICAgICAgICAgIC8vIHBoYXNlIOKAlCB0aGUgZGVmaWNpdCBhY2N1bXVsYXRlcyBhbmQgZmlyZXMgbmV4dCBzbGljZS5cbiAgICAgICAgICAgICAgICAgICAgLy8gbWluKCkgd2l0aCB0b3RhbC83IGtlZXBzIHRoZSBjYWxsIGNvdW50IGF0IH43IGV2ZW5cbiAgICAgICAgICAgICAgICAgICAgLy8gd2hlbiB0aGUgZ3Vlc3QgcnVucyBhIHNsb3cgU3lzVGljayAoZmV3ZXIgZmlyZXMgdGhlbixcbiAgICAgICAgICAgICAgICAgICAgLy8gY29ycmVjdGx5IOKAlCB0aGUgZ3Vlc3QgYXNrZWQgZm9yIHRoZW0pLiBPbmUgcGVyaW9kIHBlclxuICAgICAgICAgICAgICAgICAgICAvLyBzbGljZSBpcyBsb2FkLWJlYXJpbmc6IHR3by1wZXJpb2Qgc2xpY2VzIGxvc3QgU3lzVGlja1xuICAgICAgICAgICAgICAgICAgICAvLyB0aW1lIHdoZW5ldmVyIGV4ZWN1dGlvbiBmZWxsIGJhY2sgdG8gdGhlIGludGVycHJldGVyXG4gICAgICAgICAgICAgICAgICAgIC8vIChtZWFzdXJlZDogZ3Vlc3QgbWlsbGlzIGhhbHZlZCB3aXRoIHRiPW9mZikuXG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHdhbnQgPSAobG9hZCAmIDB4ZmZmZmZmKSArIDY0O1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBldmVuID0gTWF0aC5jZWlsKHRvdGFsIC8gNyk7XG4gICAgICAgICAgICAgICAgICAgIHNsaWNlID0gTWF0aC5taW4oMjYyMTQ0LCBNYXRoLm1heCg4MTkyLCBNYXRoLm1pbih3YW50LCBldmVuKSkpO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgfSBjYXRjaCB7IC8qIGRlZmF1bHQgc2xpY2Ugc3RhbmRzICovIH1cbiAgICAgICAgLy8gSTJDIHRhcCByZWFkcyBuZWVkIHNtYWxsIGJ1ZGdldHMgKHNlZSBidWlsZEJ1c1NwZWNzKTogZmlsbHMgbGFuZFxuICAgICAgICAvLyBwZXIgZXhlY3V0ZSgpIGNhbGwsIHNvIGNvYXJzZSBzbGljZXMgc2hpZnQgZXZlcnkgcmVhZCBieSBvbmVcbiAgICAgICAgLy8gdHJhbnNhY3Rpb24uIDQwOTYga2VlcHMgU3lzVGljayBkZWxpdmVyeSAoZW5naW5lIGFjY3VtdWxhdGVzXG4gICAgICAgIC8vIGluc3RDb3VudCBhY3Jvc3MgY2FsbHMpIGF0IH40MCUgZmFjYWRlIG92ZXJoZWFkIHdvcnN0LWNhc2UsXG4gICAgICAgIC8vIHBhaWQgb25seSBvbiBib290cyB3aXRoIHRhcC1zZXJ2ZWQgSTJDIGRldmljZXMuXG4gICAgICAgIHRyeSB7IGlmICgodGhpcyBhcyBhbnkpLmY0STJjRmluZSkgc2xpY2UgPSBNYXRoLm1pbihzbGljZSwgNDA5Nik7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICBsZXQgZG9uZSA9IDA7XG4gICAgICAgIGxldCByZW1haW5pbmcgPSBNYXRoLm1heCgxLCBNYXRoLmZsb29yKHRvdGFsKSk7XG4gICAgICAgIGxldCBndWFyZCA9IDA7XG4gICAgICAgIC8vIDI1NiBzbGljZXMgw5cgODE5MiBtaW4tc2xpY2UgPSAyTSDiiaUgYW55IGNhcHBlZCBidWRnZXQ6IGZhc3QtXG4gICAgICAgIC8vIFN5c1RpY2sgZ3Vlc3RzICh0aW55IExPQUQg4oaSIHRpbnkgc2xpY2VzKSBuZXZlciB0cnVuY2F0ZS5cbiAgICAgICAgd2hpbGUgKHJlbWFpbmluZyA+IDAgJiYgZ3VhcmQrKyA8IDI1Nikge1xuICAgICAgICAgICAgY29uc3QgYyA9IE1hdGgubWluKHNsaWNlLCByZW1haW5pbmcpO1xuICAgICAgICAgICAgbGV0IHI6IGFueSA9IG51bGw7XG4gICAgICAgICAgICB0cnkgeyByID0gbWN1LmV4ZWN1dGUoYyk7IH0gY2F0Y2ggeyBicmVhazsgfVxuICAgICAgICAgICAgZG9uZSArPSB0aGlzLmY0RGVsdGEoTnVtYmVyKHI/Lmluc3RDb3VudCksIGMpO1xuICAgICAgICAgICAgcmVtYWluaW5nIC09IGM7XG4gICAgICAgICAgICBpZiAocj8uc3RvcHBlZCkgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIGRvbmU7XG4gICAgfVxuXG4gICAgLyoqXG4gICAgICogQmFzZSBwb2xsICsgcmVsZWFzZSBkZXRlY3Rpb24gZm9yIGJpZGlyZWN0aW9uYWwgb25lLXdpcmUgbmV0cy5cbiAgICAgKiBUaGUgZW5naW5lJ3MgZ3BpbyBjaGFuZ2UgaG9va3MgZmlyZSBvbiBPVVRQVVQgd3JpdGVzIG9ubHksIHNvIGFcbiAgICAgKiBmaXJtd2FyZSByZWxlYXNlIHRvIElOUFVUIChESFQgd2FrZSByZWxlYXNlIOKGkiBwdWxsLXVwIEhJR0gpXG4gICAgICogbmV2ZXIgcHVibGlzaGVzIOKAlCB0aGUgbW9kZWwgd291bGQgd2FpdCBpbiBXQUtFX1dBSVQgZm9yZXZlci5cbiAgICAgKiBkaHRQb2xsSW5wdXQoKSBkZXRlY3RzIHRoZSByZWxlYXNlIHZpYSB0aGUgTU9ERVIgYml0cyBhbmRcbiAgICAgKiBlbXVsYXRlcyB0aGUgcHVsbC11cCB0aGUgZW5naW5lIG9taXRzLiBSdW5zIGV2ZXJ5IHRpY2sgdmlhIHRoZVxuICAgICAqIGJhc2UgcnVuTG9vcCBhbmQgZXZlcnkgc2xpY2UgdmlhIHN0ZXBEaHRGaW5lOyBzYW1lLWxldmVsIGRlZHVwXG4gICAgICoga2VlcHMgaXQgYSBuby1vcCB3aGVuIG5vdGhpbmcgbW92ZWQuXG4gICAgICovXG4gICAgcHJvdGVjdGVkIG92ZXJyaWRlIHBvbGxHcGlvQmlkaXJlY3Rpb25hbCgpOiB2b2lkIHtcbiAgICAgICAgdHJ5IHsgc3VwZXIucG9sbEdwaW9CaWRpcmVjdGlvbmFsKCk7IH0gY2F0Y2ggeyAvKiBuZXZlciBicmVhayB0aGUgdGljayAqLyB9XG4gICAgICAgIHRyeSB7IHRoaXMuZGh0UG9sbElucHV0KCk7IH0gY2F0Y2ggeyAvKiBwb2xsIG5ldmVyIGJyZWFrcyB0aGUgdGljayAqLyB9XG4gICAgfVxuXG4gICAgLyoqIEdQSU8gTU9ERVIgYml0IGZvciBhIGJvYXJkIHBpbiAoUk0wMDkwIMKnR1BJT19NT0RFUik6IHRydWUgd2hlblxuICAgICAqIHRoZSBmaXJtd2FyZSBkcml2ZXMgdGhlIHBpbiBhcyBhbiBvdXRwdXQgKGZpZWxkICE9IDAwKS4gTnVsbCB3aGVuXG4gICAgICogdW5yZWFkYWJsZSDigJQgY2FsbGVycyB0cmVhdCBudWxsIGFzIHVua25vd24uICovXG4gICAgcHJpdmF0ZSBncGlvUGluSXNPdXRwdXQocGluSWQ6IHN0cmluZyk6IGJvb2xlYW4gfCBudWxsIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IHJhdyA9IFN0cmluZyhwaW5JZCB8fCAnJykudG9VcHBlckNhc2UoKTtcbiAgICAgICAgICAgIGNvbnN0IG0gPSByYXcubWF0Y2goL15QPyhbQS1LXSkoXFxkezEsMn0pJC8pO1xuICAgICAgICAgICAgaWYgKCFtKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICAgIGNvbnN0IHBvcnQgPSBtWzFdLCBuID0gTnVtYmVyKG1bMl0pO1xuICAgICAgICAgICAgY29uc3QgZW11ID0gKHRoaXMgYXMgYW55KS5tY3U7XG4gICAgICAgICAgICBpZiAoIWVtdSB8fCB0eXBlb2YgZW11LnBlcmlwaFJlYWQgIT09ICdmdW5jdGlvbicpIHJldHVybiBudWxsO1xuICAgICAgICAgICAgY29uc3QgYmFzZSA9IDB4NDAwMjAwMDAgKyAocG9ydC5jaGFyQ29kZUF0KDApIC0gNjUpICogMHg0MDA7XG4gICAgICAgICAgICBjb25zdCBtb2RlciA9IGVtdS5wZXJpcGhSZWFkKGJhc2UgKyAweDAwLCA0KSA+Pj4gMDtcbiAgICAgICAgICAgIHJldHVybiAoKG1vZGVyID4+PiAobiAqIDIpKSAmIDB4MykgIT09IDA7XG4gICAgICAgIH0gY2F0Y2ggeyByZXR1cm4gbnVsbDsgfVxuICAgIH1cblxuICAgIC8qKiBTYW1wbGUgb25lLXdpcmUgbW9kZWwgZHJpdmUgb24gYm9hcmQgcGlucyBuZXR0ZWQgdG8gaXQgYW5kXG4gICAgICogcHVibGlzaCBlZGdlcyB0aGUgb3V0cHV0LW9ubHkgY2hhbmdlIGhvb2tzIG1pc3MgKHNlZSBhYm92ZSkuXG4gICAgICogTU9ERS1hd2FyZSBidXMgcG9saWN5OiB3aGlsZSB0aGUgZmlybXdhcmUgaG9sZHMgdGhlIHBpbiBhc1xuICAgICAqIE9VVFBVVCwgT0RSLWRyaXZlIHBvbGxpbmcgZmVlZHMgdGhlIG1vZGVsIChob29rcyBhcmUgb25lLXNob3QpOyBvbmNlXG4gICAgICogZmlybXdhcmUgcmVsZWFzZXMgdG8gSU5QVVQsIHRoZSBydW5uZXIgSVMgdGhlIHB1bGwtdXA6IHB1c2ggSElHSFxuICAgICAqIHdoaWxlIHRoZSBtb2RlbCBpZGxlcywgb3IgdGhlIG1vZGVsJ3MgZHJpdmVuIGxldmVsIHdoaWxlIGl0XG4gICAgICogZHJpdmVzIChfZHJpdmluZ0J1cyksIGFuZCBwdWJsaXNoIGNoYW5nZXMgc28gdGhlIG1vZGVsIHNlZXNcbiAgICAgKiByZWxlYXNlICsgQUNLIGVkZ2VzLiAqL1xuICAgIHByaXZhdGUgZGh0UG9sbElucHV0KCk6IHZvaWQge1xuICAgICAgICBpZiAoISh0aGlzIGFzIGFueSkubWN1KSByZXR1cm47XG4gICAgICAgIC8vIE5vIG9uZS13aXJlIG1vZGVsIG9uIHRoaXMgYm9vdDogdGhlIHNjYW4gYmVsb3cgd291bGQgZmluZFxuICAgICAgICAvLyBub3RoaW5nIOKAlCByZXR1cm4gb24gdGhlIGNhY2hlZCBmbGFnIChvbmUgcHJvcGVydHkgcmVhZCkuXG4gICAgICAgIGlmICgodGhpcyBhcyBhbnkpLmY0RGh0UHJlc2VudCA9PT0gZmFsc2UpIHJldHVybjtcbiAgICAgICAgZm9yIChjb25zdCBbaWQsIGluc3RdIG9mICh0aGlzIGFzIGFueSkuaW5zdGFuY2VzKSB7XG4gICAgICAgICAgICBsZXQgYmlkaSA9IGZhbHNlO1xuICAgICAgICAgICAgdHJ5IHsgYmlkaSA9IHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5pc1RyYW5zYWN0aW9uQWN0aXZlID09PSAnZnVuY3Rpb24nIHx8IHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5vbk9uZVdpcmVSZXNldCA9PT0gJ2Z1bmN0aW9uJzsgfSBjYXRjaCB7IGJpZGkgPSBmYWxzZTsgfVxuICAgICAgICAgICAgaWYgKCFiaWRpKSBjb250aW51ZTtcbiAgICAgICAgICAgIGxldCBtb2RlbERyaXZpbmcgPSBmYWxzZTtcbiAgICAgICAgICAgIGxldCBtb2RlbEhpZ2ggPSB0cnVlO1xuICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICBtb2RlbERyaXZpbmcgPSAhIShpbnN0IGFzIGFueSk/Ll9kcml2aW5nQnVzO1xuICAgICAgICAgICAgICAgIGNvbnN0IGx2ID0gTnVtYmVyKChpbnN0IGFzIGFueSk/Ll9sYXN0RHJpdmVuVm9sdGFnZSk7XG4gICAgICAgICAgICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShsdikpIG1vZGVsSGlnaCA9IGx2ID4gMS44O1xuICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGZhbGwgdGhyb3VnaCB0byBwdWxsLXVwICovIH1cbiAgICAgICAgICAgIGZvciAoY29uc3QgY1BpbiBvZiBbJ0RBVEEnLCAnU0RBJywgJ0RRJ10pIHtcbiAgICAgICAgICAgICAgICBjb25zdCBuZXQgPSAodGhpcyBhcyBhbnkpLnBpblRvTmV0LmdldChgJHtpZH06JHtjUGlufWApO1xuICAgICAgICAgICAgICAgIGlmIChuZXQgPT09IHVuZGVmaW5lZCkgY29udGludWU7XG4gICAgICAgICAgICAgICAgZm9yIChjb25zdCBbbm9kZSwgbmV0SWRdIG9mICh0aGlzIGFzIGFueSkucGluVG9OZXQpIHtcbiAgICAgICAgICAgICAgICAgICAgaWYgKG5ldElkICE9PSBuZXQpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBzZXAgPSBub2RlLmluZGV4T2YoJzonKTtcbiAgICAgICAgICAgICAgICAgICAgaWYgKHNlcCA8IDApIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICBpZiAobm9kZS5zbGljZSgwLCBzZXApICE9PSAodGhpcyBhcyBhbnkpLmJvYXJkSWQpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBiUGluID0gbm9kZS5zbGljZShzZXAgKyAxKTtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgcmF3ID0gU3RyaW5nKGJQaW4gfHwgJycpLnRvVXBwZXJDYXNlKCk7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IG1tID0gcmF3Lm1hdGNoKC9eUD8oW0EtS10pKFxcZHsxLDJ9KSQvKTtcbiAgICAgICAgICAgICAgICAgICAgaWYgKCFtbSkgY29udGludWU7XG4gICAgICAgICAgICAgICAgICAgIC8vIE1PREVSID09IDAwIChpbnB1dCkg4oaSIGZpcm13YXJlIHJlbGVhc2VkIHRoZSBidXMuXG4gICAgICAgICAgICAgICAgICAgIGxldCBpbnB1dE1vZGUgPSBmYWxzZTtcbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGVtdSA9ICh0aGlzIGFzIGFueSkubWN1O1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGVtdSAmJiB0eXBlb2YgZW11LnBlcmlwaFJlYWQgPT09ICdmdW5jdGlvbicpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBiYXNlID0gMHg0MDAyMDAwMCArIChtbVsxXS5jaGFyQ29kZUF0KDApIC0gNjUpICogMHg0MDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgbW9kZXIgPSBlbXUucGVyaXBoUmVhZChiYXNlICsgMHgwMCwgNCkgPj4+IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaW5wdXRNb2RlID0gKCgobW9kZXIgPj4+IChOdW1iZXIobW1bMl0pICogMikpICYgMHgzKSA9PT0gMCk7XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyBjb250aW51ZTsgfVxuICAgICAgICAgICAgICAgICAgICBpZiAoIWlucHV0TW9kZSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgLy8gT1VUUFVUOiBmaXJtd2FyZSBkcml2ZXMgdGhlIGJ1cyAoZS5nLiB0aGUgREhUXG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBXQUtFIExPVykuIFRoZSBlbmdpbmUgZ3BpbyBob29rcyBhcmUgb25lLXNob3RcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIChmaXJlIG9uY2UgcGVyIHBpbiwgdGhlbiBkaWUpLCBzbyBwb2xsIE9EUiBhbmRcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIGZlZWQgdGhlIG1vZGVsIGRpcmVjdGx5IOKAlCBvdGhlcndpc2UgV0FLRSBuZXZlclxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gYXJyaXZlcyBhbmQgcmVhZHMgc3RheSBOYU4uIENoYW5nZS1mZWQgb25seS5cbiAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZW11ID0gKHRoaXMgYXMgYW55KS5tY3U7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGVtdSAmJiB0eXBlb2YgZW11LnBlcmlwaFJlYWQgPT09ICdmdW5jdGlvbicpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgYmFzZSA9IDB4NDAwMjAwMDAgKyAobW1bMV0uY2hhckNvZGVBdCgwKSAtIDY1KSAqIDB4NDAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBvZHIgPSBlbXUucGVyaXBoUmVhZChiYXNlICsgMHgxNCwgNCkgPj4+IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGxvdyA9ICgob2RyID4+PiBOdW1iZXIobW1bMl0pKSAmIDEpID09PSAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBrZXkgPSBgZGh0OiR7aWR9OiR7Y1Bpbn1gO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBjYWNoZSA9ICgodGhpcyBhcyBhbnkpLmY0RGh0RHJpdmUgPSAodGhpcyBhcyBhbnkpLmY0RGh0RHJpdmUgfHwge30pO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoY2FjaGVba2V5XSAhPT0gbG93KSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYWNoZVtrZXldID0gbG93O1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgKGluc3QgYXMgYW55KS5zZXRQaW5Wb2x0YWdlPy4oY1BpbiwgbG93ID8gMCA6IDMuMyk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgKGluc3QgYXMgYW55KS5vblBpblN0YXRlQ2hhbmdlPy4oY1BpbiwgIWxvdywgTWF0aC5mbG9vcigodGhpcyBhcyBhbnkpLnNpbUN5Y2xlQ291bnQgfHwgMCkpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7ICh0aGlzIGFzIGFueSkuZW5naW5lLnNldEdwaW9JbnB1dD8uKGJQaW4sICFsb3cpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIFN5bmMgdGhlIHB1Ymxpc2hlZCBsZXZlbDogdGhlIGRpcmVjdFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gZmVlZCBhYm92ZSBieXBhc3NlcyBwdWJsaXNoR3Bpbywgc29cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIHBpblN0YXRlcyBrZXB0IHRoZSBzdGFsZSBISUdIIGFuZCB0aGVcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIElOUFVULWJyYW5jaCByZWxlYXNlIHB1Ymxpc2ggYmVsb3dcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIChkZWR1cGVkIG9uIHBpblN0YXRlcykgbmV2ZXIgcmVhY2hlZFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gdGhlIG1vZGVsIOKAlCBESFQgc3R1Y2sgaW4gV0FLRV9XQUlULFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gcmVsZWFzZSBISUdIIG5ldmVyIGxvZ2dlZCAocHJvdmVuIGJ5XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBESFRfTE9HIHRyYWNlLCAyMDI2LTEyLTEwKS5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICh0aGlzIGFzIGFueSkucGluU3RhdGVzW2JQaW5dID0gIWxvdztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBkcml2ZSBwb2xsIG5ldmVyIGJyZWFrcyB0aGUgdGljayAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICBjb25zdCBoaWdoID0gbW9kZWxEcml2aW5nID8gbW9kZWxIaWdoIDogdHJ1ZTsgLy8gaWRsZSBwdWxsLXVwXG4gICAgICAgICAgICAgICAgICAgIHRyeSB7ICh0aGlzIGFzIGFueSkuZW5naW5lLnNldEdwaW9JbnB1dD8uKGJQaW4sIGhpZ2gpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgaWYgKCh0aGlzIGFzIGFueSkucGluU3RhdGVzW2JQaW5dICE9PSAhIWhpZ2gpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7ICh0aGlzIGFzIGFueSkucHVibGlzaEdwaW8oYlBpbiwgISFoaWdoKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgLy8gUmVsZWFzZSByZXNldHMgdGhlIE9VVFBVVC1kcml2ZSBjYWNoZTogd2l0aG91dCB0aGlzXG4gICAgICAgICAgICAgICAgICAgIC8vIHRoZSBuZXh0IFdBS0UgTE9XIGxvb2tzIHVuY2hhbmdlZCAoY2FjaGUgc3RpbGxcbiAgICAgICAgICAgICAgICAgICAgLy8gbG93PXRydWUgZnJvbSB0aGUgcHJldmlvdXMgdHJhbnNhY3Rpb24sIHdob3NlXG4gICAgICAgICAgICAgICAgICAgIC8vIHJlbGVhc2Ugd2VudCB0aHJvdWdoIHRoaXMgSU5QVVQgYnJhbmNoKSBhbmQgaXNcbiAgICAgICAgICAgICAgICAgICAgLy8gbmV2ZXIgZmVkIOKAlCBldmVyeSByZWFkIGFmdGVyIHRoZSBmaXJzdCBzdGF5ZWQgTmFOXG4gICAgICAgICAgICAgICAgICAgIC8vIChwcm92ZW4gMjAyNi0xMi0xMDogZmlyc3QgREhUX1JFQUQgMjQuMDAvNTAuMDEsXG4gICAgICAgICAgICAgICAgICAgIC8vIGFsbCBsYXRlciByZWFkcyBuYW4pLlxuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgY2FjaGUgPSAoKHRoaXMgYXMgYW55KS5mNERodERyaXZlID0gKHRoaXMgYXMgYW55KS5mNERodERyaXZlIHx8IHt9KTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNhY2hlW2BkaHQ6JHtpZH06JHtjUGlufWBdID0gZmFsc2U7XG4gICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBjYWNoZSByZXNldCBuZXZlciBicmVha3MgdGhlIHRpY2sgKi8gfVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgIH1cblxuICAgIC8qKiBGNCBkZWx0YSBjb250cmFjdDogdGhlIGZhY2FkZSByZXBvcnRzIENVTVVMQVRJVkUgaW5zdENvdW50ICh6ZXJvZWRcbiAgICAgKiAgb25seSBvbiByZXNldCksIHNvIGV2ZXJ5IGV4ZWN1dGUoKSByZXR1cm4gbXVzdCBiZSBkaWZmZXJlbmNlZCBiZWZvcmVcbiAgICAgKiAgaXQgcmVhY2hlcyB0aGUgYmFzZSBzaW1DeWNsZUNvdW50IOKAlCBvdGhlcndpc2UgdGhlIHBhY2UgcGlsbCBjbGltYnNcbiAgICAgKiAgd2l0aG91dCBib3VuZC4gU2FtZSBkaXNjaXBsaW5lIGFzIEYxIHJldGlyZWREZWx0YS4gKi9cbiAgICBwcml2YXRlIGY0TGFzdEFicyA9IC0xO1xuICAgIHByaXZhdGUgZjREZWx0YShhYnM6IG51bWJlciwgZmFsbGJhY2s6IG51bWJlcik6IG51bWJlciB7XG4gICAgICAgIGNvbnN0IGEgPSBNYXRoLmZsb29yKE51bWJlcihhYnMpKTtcbiAgICAgICAgY29uc3QgZmIgPSBNYXRoLm1heCgxLCBNYXRoLmZsb29yKE51bWJlcihmYWxsYmFjaykpIHx8IDEpO1xuICAgICAgICBpZiAoTnVtYmVyLmlzRmluaXRlKGEpICYmIGEgPj0gMCAmJiB0aGlzLmY0TGFzdEFicyA+PSAwICYmIGEgPj0gdGhpcy5mNExhc3RBYnMpIHtcbiAgICAgICAgICAgIGNvbnN0IGQgPSBhIC0gdGhpcy5mNExhc3RBYnM7XG4gICAgICAgICAgICB0aGlzLmY0TGFzdEFicyA9IGE7XG4gICAgICAgICAgICByZXR1cm4gTWF0aC5tYXgoMSwgZCk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKE51bWJlci5pc0Zpbml0ZShhKSAmJiBhID49IDApIHRoaXMuZjRMYXN0QWJzID0gYTtcbiAgICAgICAgcmV0dXJuIGZiO1xuICAgIH1cblxuICAgIC8qKiBQZXItYm9vdCBjYWNoZWQgY29tcG9uZW50IHJlZiAoYnVpbHQgaW4gbG9hZEZpcm13YXJlIG5leHQgdG8gdGhlXG4gICAgICogIEFEQyBjYWNoZSk6IGRyYWlucyBtdXN0IG5vdCBzY2FuIHRoZSBpbnN0YW5jZSBtYXAgZXZlcnkgOG1zLlxuICAgICAqICBGYWxscyBiYWNrIHRvIGEgbGl2ZSBzY2FuIHdoZW4gdGhlIGNhY2hlIGlzIGFic2VudCAocHJlLWJvb3QpLFxuICAgICAqICBzbyB0aGUgcmVzb2x2ZWQgc2luayBpcyBpZGVudGljYWwgZWl0aGVyIHdheS4gKi9cbiAgICBwcml2YXRlIGY0U2luayhraW5kOiAnbHRkYycgfCAndXNiJyk6IGFueSB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgICBjb25zdCBzID0gKHRoaXMgYXMgYW55KS5mNFNpbmtzO1xuICAgICAgICAgICAgaWYgKHMgJiYgc1traW5kXSAhPT0gdW5kZWZpbmVkKSByZXR1cm4gc1traW5kXSB8fCBudWxsO1xuICAgICAgICB9IGNhdGNoIHsgLyogZmFsbCB0aHJvdWdoIHRvIHRoZSBsaXZlIHNjYW4gKi8gfVxuICAgICAgICB0cnkge1xuICAgICAgICAgICAgZm9yIChjb25zdCBpbnN0IG9mIHRoaXMuaW5zdGFuY2VzLnZhbHVlcygpKSB7XG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgdCA9IFN0cmluZygoaW5zdCBhcyBhbnkpPy50eXBlIHx8ICcnKS50b0xvd2VyQ2FzZSgpO1xuICAgICAgICAgICAgICAgICAgICBpZiAoa2luZCA9PT0gJ2x0ZGMnICYmIHQgPT09ICdvcGVuaHctbHRkYy1kaXNwbGF5JykgcmV0dXJuIGluc3Q7XG4gICAgICAgICAgICAgICAgICAgIGlmIChraW5kID09PSAndXNiJyAmJiB0ID09PSAnb3Blbmh3LXVzYi1kZXZpY2UnKSByZXR1cm4gaW5zdDtcbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgIHJldHVybiBudWxsO1xuICAgIH1cblxuICAgIC8qKiBOYXRpdmXihpJKUyBSVEMgbWlycm9yIChzZWUgYnVpbGRCdXNTcGVjcyBzZXJ2ZWQtcGFydGl0aW9uKTpcbiAgICAgKiAgbW9kZWwtc2VydmVkIHJlYWQgYWRkcmVzc2VzIGhhdmUgbm8gdGFwLXNsYXZlIHNwZWMgKGl0IHdvdWxkIHNoYWRvd1xuICAgICAqICB0aGUgbmF0aXZlIHJlZ2ZpbGUpLCBzbyB0aGUgSlMgUlRDIG1vZGVsIG5ldmVyIHNlZXMgZ3Vlc3Qgd3JpdGVzLlxuICAgICAqICBQb2xsIHRoZSBuYXRpdmUgcmVnZmlsZSBhbmQgcmViYXNlIHRoZSBKUyBjbG9jayBvbiBjaGFuZ2U7IHRoZSBKU1xuICAgICAqICBjbG9jayB0aGVuIHRpY2tzIGxpdmUgZnJvbSB0aGUgZ3Vlc3Qtc2V0IHRpbWUuIElkbGUgY29zdCBpcyBvbmVcbiAgICAgKiAgcHJvcGVydHkgcmVhZCB3aGVuIG5vIFJUQyBtaXJyb3IgaXMgY2FjaGVkLiAqL1xuICAgIHByaXZhdGUgZHJhaW5SdGMoKTogdm9pZCB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgICBjb25zdCBpbnN0ID0gKHRoaXMgYXMgYW55KS5mNFJ0Y01pcnJvcjtcbiAgICAgICAgICAgIGlmICghaW5zdCB8fCB0eXBlb2YgaW5zdC5vbkkyQ1dyaXRlUmVnaXN0ZXIgIT09ICdmdW5jdGlvbicpIHJldHVybjtcbiAgICAgICAgICAgIGNvbnN0IG1jdSA9ICh0aGlzIGFzIGFueSkubWN1O1xuICAgICAgICAgICAgY29uc3QgcmcgPSBtY3U/LnJlZ2ZpbGVHZXQ7XG4gICAgICAgICAgICBpZiAoIW1jdSB8fCB0eXBlb2YgcmcgIT09ICdmdW5jdGlvbicpIHJldHVybjtcbiAgICAgICAgICAgIGNvbnN0IHJlZ3M6IG51bWJlcltdID0gW107XG4gICAgICAgICAgICBmb3IgKGxldCBvID0gMDsgbyA8IDc7IG8rKykge1xuICAgICAgICAgICAgICAgIHRyeSB7IHJlZ3MucHVzaChOdW1iZXIocmcuY2FsbChtY3UsICdJMkMxJywgbykpICYgMHhmZik7IH0gY2F0Y2ggeyByZXR1cm47IH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGNvbnN0IGtleSA9IHJlZ3Muam9pbignLCcpO1xuICAgICAgICAgICAgaWYgKCh0aGlzIGFzIGFueSkuZjRSdGNLZXkgPT09IGtleSkgcmV0dXJuO1xuICAgICAgICAgICAgKHRoaXMgYXMgYW55KS5mNFJ0Y0tleSA9IGtleTtcbiAgICAgICAgICAgIHRyeSB7IGluc3Qub25JMkNXcml0ZVJlZ2lzdGVyKDAsIHJlZ3MpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgfSBjYXRjaCB7IC8qIG1pcnJvciBuZXZlciBicmVha3MgdGhlIGRyYWluICovIH1cbiAgICB9XG5cbiAgICAvKiogSlPihpJuYXRpdmUgRlQ1MzM2IHRvdWNoIG1pcnJvciAoc2VlIGJ1aWxkQnVzU3BlY3MgZnRBZGRycyk6XG4gICAgICogIHRoZSBndWVzdCByZWFkcyB0aGUgZW5naW5lIHJlZ2ZpbGUgYXQgMHgzOCBzeW5jaHJvbm91c2x5LCBzb1xuICAgICAqICBwdXNoIHRoZSBjb21wb25lbnQgdG91Y2ggaW1hZ2UgKFREX1NUQVRVUyAweDAyLCBUT1VDSDFcbiAgICAgKiAgWEgvWEwvWUgvWUwgMHgwMy4uMHgwNiDigJQgRm9jYWxUZWNoIEZUNTMzNiByZWdpc3RlciBtYXApIGludG9cbiAgICAgKiAgcmVncyAweDAyLi4weDA2IHdoZW5ldmVyIGl0IGNoYW5nZXMuIElkbGUgY29zdDogb25lIHByb3BlcnR5XG4gICAgICogIHJlYWQgd2hlbiBubyB0b3VjaCBpbnN0YW5jZSBpcyBjYWNoZWQuICovXG4gICAgcHJpdmF0ZSBkcmFpbkZ0NTMzNigpOiB2b2lkIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IGluc3QgPSAodGhpcyBhcyBhbnkpLmY0RnRUb3VjaDtcbiAgICAgICAgICAgIGlmICghaW5zdCB8fCB0eXBlb2YgaW5zdC5mdDUzMzZSZWdpc3RlciAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuO1xuICAgICAgICAgICAgY29uc3QgbWN1ID0gKHRoaXMgYXMgYW55KS5tY3U7XG4gICAgICAgICAgICBpZiAoIW1jdSB8fCB0eXBlb2YgbWN1LnJlZ2ZpbGVTZXQgIT09ICdmdW5jdGlvbicpIHJldHVybjtcbiAgICAgICAgICAgIGNvbnN0IHZhbHM6IG51bWJlcltdID0gW107XG4gICAgICAgICAgICBmb3IgKGxldCByID0gMHgwMjsgciA8PSAweDA2OyByKyspIHtcbiAgICAgICAgICAgICAgICB2YWxzLnB1c2goTnVtYmVyKGluc3QuZnQ1MzM2UmVnaXN0ZXIocikpICYgMHhmZik7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBjb25zdCBrZXkgPSB2YWxzLmpvaW4oJywnKTtcbiAgICAgICAgICAgIGlmICgodGhpcyBhcyBhbnkpLmY0RnRLZXkgPT09IGtleSkgcmV0dXJuO1xuICAgICAgICAgICAgKHRoaXMgYXMgYW55KS5mNEZ0S2V5ID0ga2V5O1xuICAgICAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCB2YWxzLmxlbmd0aDsgaSsrKSB7XG4gICAgICAgICAgICAgICAgdHJ5IHsgbWN1LnJlZ2ZpbGVTZXQoJ0kyQzEnLCAweDAyICsgaSwgdmFsc1tpXSk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgfVxuICAgICAgICB9IGNhdGNoIHsgLyogbWlycm9yIG5ldmVyIGJyZWFrcyB0aGUgZHJhaW4gKi8gfVxuICAgIH1cblxuICAgIC8qKiBQdXNoIE9TIGVudHJvcHkgd29yZHMgaW50byB0aGUgZW5naW5lIFJORyBwb29sIChzZWUgYm9vdCBzZWVkKS5cbiAgICAgKiAgTm8tb3Agd2hlbiB0aGUgZmFjYWRlIGxhY2tzIHRoZSBiaW5kaW5nIChvbGRlciBidW5kbGVzKS4gKi9cbiAgICBwcml2YXRlIGY0U2VlZFJuZyhuOiBudW1iZXIpOiB2b2lkIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IG1jdSA9ICh0aGlzIGFzIGFueSkubWN1O1xuICAgICAgICAgICAgaWYgKCFtY3UgfHwgdHlwZW9mIG1jdS5ybmdTZWVkRW50cm9weSAhPT0gJ2Z1bmN0aW9uJykgcmV0dXJuO1xuICAgICAgICAgICAgY29uc3QgY291bnQgPSBNYXRoLm1heCgxLCBNYXRoLm1pbig2NCwgTWF0aC5mbG9vcihuKSB8fCAwKSk7XG4gICAgICAgICAgICBsZXQgd29yZHM6IG51bWJlcltdID0gW107XG4gICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgIGNvbnN0IGFyciA9IG5ldyBVaW50MzJBcnJheShjb3VudCk7XG4gICAgICAgICAgICAgICAgKGdsb2JhbFRoaXMgYXMgYW55KT8uY3J5cHRvPy5nZXRSYW5kb21WYWx1ZXM/LihhcnIpO1xuICAgICAgICAgICAgICAgIHdvcmRzID0gQXJyYXkuZnJvbShhcnIpO1xuICAgICAgICAgICAgICAgIGlmICh3b3Jkcy5ldmVyeSgodykgPT4gdyA9PT0gMCkpIHRocm93IG5ldyBFcnJvcignbm8gY3J5cHRvIGVudHJvcHknKTtcbiAgICAgICAgICAgIH0gY2F0Y2gge1xuICAgICAgICAgICAgICAgIHdvcmRzID0gW107XG4gICAgICAgICAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBjb3VudDsgaSsrKSB7XG4gICAgICAgICAgICAgICAgICAgIHdvcmRzLnB1c2goTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogMHgxMDAwMDAwMDApID4+PiAwKTtcbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBtY3Uucm5nU2VlZEVudHJvcHkod29yZHMpO1xuICAgICAgICB9IGNhdGNoIHsgLyogc2VlZCBuZXZlciBicmVha3Mgc3RlcHBpbmcgKi8gfVxuICAgIH1cblxuICAgIC8qKiBQZXItYm9vdCBjYWNoZWQgUFdNIGxpc3RlbmVyIGxpc3QgKHNhbWUgcHJlZGljYXRlcyBhcyB0aGUgZm9ybWVyXG4gICAgICogIHBlci1kcmFpbiBzY2FuKTogaW5zdGFuY2VzIGFyZSBzdGF0aWMgcGVyIGJvb3QsIHNvIHRoZSBkcmFpbiBvbmx5XG4gICAgICogIHdhbGtzIHRoZSBsaXN0ZW5lcnMgaW5zdGVhZCBvZiBldmVyeSBpbnN0YW5jZS4gKi9cbiAgICBwcml2YXRlIGY0UHdtTGlzdGVuZXJzKCk6IGFueVtdIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IGNhY2hlZCA9ICh0aGlzIGFzIGFueSkuZjRQd21JbnN0cztcbiAgICAgICAgICAgIGlmIChBcnJheS5pc0FycmF5KGNhY2hlZCkpIHJldHVybiBjYWNoZWQ7XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBmYWxsIHRocm91Z2ggdG8gdGhlIGxpdmUgc2NhbiAqLyB9XG4gICAgICAgIGNvbnN0IG91dDogYW55W10gPSBbXTtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGZvciAoY29uc3QgaW5zdCBvZiB0aGlzLmluc3RhbmNlcy52YWx1ZXMoKSkge1xuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGlmICh0eXBlb2YgKGluc3QgYXMgYW55KT8ub25QV00gIT09ICdmdW5jdGlvbicpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICBpZiAodHlwZW9mIChpbnN0IGFzIGFueSk/LmdldFBXTVBpbk5hbWVzID09PSAnZnVuY3Rpb24nKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgb3V0LnB1c2goaW5zdCk7XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICByZXR1cm4gb3V0O1xuICAgIH1cblxuICAgIC8qKiBQZXItYm9vdCBBREMgbmV0IGNhY2hlOiBuZXRzIG5ldmVyIGNoYW5nZSBtaWQtcnVuLCBzbyByZXNvbHZlIHRoZVxuICAgICAqICBib2FyZC1waW4gbmV0cyArIG9mZi1ib2FyZCBkcml2ZXJzICsgcmFpbCB0YXJnZXRzICsgM1YzIG5ldHMgb25jZVxuICAgICAqICBpbnN0ZWFkIG9mIHNjYW5uaW5nIHBpblRvTmV0IChPKE7Csikgc3RyaW5nIHNsaWNpbmcpIG9uIGV2ZXJ5IDhtc1xuICAgICAqICBkcmFpbi4gUmVidWlsdCBldmVyeSBsb2FkRmlybXdhcmU7IHRoZSBkcmFpbiBiZWxvdyBvbmx5IHdhbGtzIGl0LiAqL1xuICAgIHByaXZhdGUgYnVpbGRBZGNDYWNoZSgpOiB2b2lkIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGNvbnN0IHBpbnMgPSBbJ1BBMCcsICdQQTEnLCAnUEEyJywgJ1BBMycsICdQQTQnLCAnUEE1JywgJ1BBNicsICdQQTcnLFxuICAgICAgICAgICAgICAgICdQQjAnLCAnUEIxJywgJ1BDMCcsICdQQzEnLCAnUEMyJywgJ1BDMycsICdQQzQnLCAnUEM1J107XG4gICAgICAgICAgICBjb25zdCBjaEZvcjogUmVjb3JkPHN0cmluZywgbnVtYmVyPiA9IHtcbiAgICAgICAgICAgICAgICBQQTA6IDAsIFBBMTogMSwgUEEyOiAyLCBQQTM6IDMsIFBBNDogNCwgUEE1OiA1LCBQQTY6IDYsIFBBNzogNyxcbiAgICAgICAgICAgICAgICBQQjA6IDgsIFBCMTogOSwgUEMwOiAxMCwgUEMxOiAxMSwgUEMyOiAxMiwgUEMzOiAxMywgUEM0OiAxNCwgUEM1OiAxNSxcbiAgICAgICAgICAgIH07XG4gICAgICAgICAgICBjb25zdCBib2FyZE5ldE9mID0gbmV3IE1hcDxzdHJpbmcsIG51bWJlciB8IHVuZGVmaW5lZD4oKTtcbiAgICAgICAgICAgIGNvbnN0IGJvYXJkUGluc09uTmV0ID0gbmV3IE1hcDxudW1iZXIsIFNldDxzdHJpbmc+PigpO1xuICAgICAgICAgICAgY29uc3QgZHJpdmVyc09uTmV0ID0gbmV3IE1hcDxudW1iZXIsIEFycmF5PHsgaW5zdDogYW55OyBwaW46IHN0cmluZyB9Pj4oKTtcbiAgICAgICAgICAgIGNvbnN0IG5ldHNXaXRoM1YzID0gbmV3IFNldDxudW1iZXI+KCk7XG4gICAgICAgICAgICBmb3IgKGNvbnN0IHBpbiBvZiBwaW5zKSBib2FyZE5ldE9mLnNldChwaW4sIHVuZGVmaW5lZCk7XG4gICAgICAgICAgICBmb3IgKGNvbnN0IFtub2RlLCBuZXRJZF0gb2YgKHRoaXMucGluVG9OZXQgYXMgTWFwPHN0cmluZywgbnVtYmVyPikpIHtcbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBzZXAgPSBub2RlLmluZGV4T2YoJzonKTtcbiAgICAgICAgICAgICAgICAgICAgaWYgKHNlcCA8IDApIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBpZCA9IG5vZGUuc2xpY2UoMCwgc2VwKTtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgcG4gPSBub2RlLnNsaWNlKHNlcCArIDEpO1xuICAgICAgICAgICAgICAgICAgICBjb25zdCB1cCA9IHBuLnRvVXBwZXJDYXNlKCk7XG4gICAgICAgICAgICAgICAgICAgIGlmIChpZCA9PT0gdGhpcy5ib2FyZElkKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoYm9hcmROZXRPZi5oYXModXApKSBib2FyZE5ldE9mLnNldCh1cCwgbmV0SWQpO1xuICAgICAgICAgICAgICAgICAgICAgICAgbGV0IHNldCA9IGJvYXJkUGluc09uTmV0LmdldChuZXRJZCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoIXNldCkgeyBzZXQgPSBuZXcgU2V0KCk7IGJvYXJkUGluc09uTmV0LnNldChuZXRJZCwgc2V0KTsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgc2V0LmFkZCh1cCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoLzNWMy9pLnRlc3QocG4pKSBuZXRzV2l0aDNWMy5hZGQobmV0SWQpO1xuICAgICAgICAgICAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgaW5zdCA9IHRoaXMuaW5zdGFuY2VzLmdldChpZCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoIWluc3QpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgbGV0IGFyciA9IGRyaXZlcnNPbk5ldC5nZXQobmV0SWQpO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKCFhcnIpIHsgYXJyID0gW107IGRyaXZlcnNPbk5ldC5zZXQobmV0SWQsIGFycik7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgIGFyci5wdXNoKHsgaW5zdCwgcGluOiBwbiB9KTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBvbmUgbm9kZSBuZXZlciBicmVha3MgdGhlIGNhY2hlICovIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGNvbnN0IHBpblJlY3MgPSBwaW5zLm1hcCgocGluKSA9PiAoeyBwaW4sIGNoOiBjaEZvcltwaW5dLCBuZXRJZDogYm9hcmROZXRPZi5nZXQocGluKSB9KSk7XG4gICAgICAgICAgICBjb25zdCByYWlsczogQXJyYXk8eyBpbnN0OiBhbnk7IG5tOiBzdHJpbmc7IG5ldElkOiBudW1iZXIgfCB1bmRlZmluZWQgfT4gPSBbXTtcbiAgICAgICAgICAgIGZvciAoY29uc3QgaW5zdCBvZiB0aGlzLmluc3RhbmNlcy52YWx1ZXMoKSkge1xuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGlmICh0eXBlb2YgKGluc3QgYXMgYW55KT8uZ2V0UGluVm9sdGFnZSAhPT0gJ2Z1bmN0aW9uJykgY29udGludWU7XG4gICAgICAgICAgICAgICAgICAgIGZvciAoY29uc3Qgbm0gb2YgWydWQ0MnLCAnMSddKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGtleSA9IGAkeyhpbnN0IGFzIGFueSk/LmlkfToke25tfWA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgcmFpbHMucHVzaCh7IGluc3QsIG5tLCBuZXRJZDogKHRoaXMucGluVG9OZXQgYXMgTWFwPHN0cmluZywgbnVtYmVyPikuZ2V0KGtleSkgfSk7XG4gICAgICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgKHRoaXMgYXMgYW55KS5mNEFkY0NhY2hlID0geyBwaW5zOiBwaW5SZWNzLCBkcml2ZXJzT25OZXQsIGJvYXJkUGluc09uTmV0LCBuZXRzV2l0aDNWMywgcmFpbHMgfTtcbiAgICAgICAgfSBjYXRjaCB7IHRyeSB7ICh0aGlzIGFzIGFueSkuZjRBZGNDYWNoZSA9IG51bGw7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB9XG4gICAgfVxuXG4gICAgY29uc3RydWN0b3IoXG4gICAgICAgIGhleERhdGE6IHN0cmluZyxcbiAgICAgICAgY29tcG9uZW50c0RlZjogYW55W10sXG4gICAgICAgIHdpcmVzRGVmOiBhbnlbXSxcbiAgICAgICAgb25TdGF0ZVVwZGF0ZTogKHN0YXRlOiBhbnkpID0+IHZvaWQsXG4gICAgICAgIG9wdGlvbnM6IEFWUlJ1bm5lck9wdGlvbnMgJiB7IGNoaXA/OiBzdHJpbmc7IHNlc3Npb25JZD86IHN0cmluZzsgZ2F0ZXdheVVybD86IHN0cmluZyB9ID0ge30sXG4gICAgKSB7XG4gICAgICAgIHN1cGVyKGhleERhdGEsIGNvbXBvbmVudHNEZWYsIHdpcmVzRGVmLCBvblN0YXRlVXBkYXRlLCBvcHRpb25zKTtcbiAgICAgICAgLy8gQ2hpcCBtYXA6IEY0MDEvRjQxMS9GNDA3L0Y0MDdWRS9GNDI5IHBhY2thZ2UgdGFibGUgKGRlZmF1bHRcbiAgICAgICAgLy8gc3RtMzJmNDA3IERpc2NvdmVyeSkuIEF0dHIgLyBvcHRpb24gd2luczsgYm9hcmQgVFlQRSBpbXBsaWVzIHRoZVxuICAgICAgICAvLyBjaGlwIHdoZW4gYWJzZW50IChvcGVuaHctc3RtMzJmNDI5IOKGkiBzdG0zMmY0MjksIOKApikuXG4gICAgICAgIGNvbnN0IG9wdENoaXAgPSBTdHJpbmcoKG9wdGlvbnMgYXMgYW55KT8uY2hpcCB8fCAnJyk7XG4gICAgICAgIGNvbnN0IHR5cGVTdHIgPSBTdHJpbmcoKG9wdGlvbnMgYXMgYW55KT8uYm9hcmRUeXBlIHx8ICcnKTtcbiAgICAgICAgdGhpcy5jaGlwID0gKC9eW2EtejAtOV8rLV0rJC9pLnRlc3Qob3B0Q2hpcCkgJiYgb3B0Q2hpcCA/IG9wdENoaXAgOiBmNENoaXBGb3JUeXBlKHR5cGVTdHIpKS50b0xvd2VyQ2FzZSgpO1xuICAgICAgICBpZiAoZjRTZXJpYWxVc2FydCh0aGlzLmNoaXApID09PSAyKSB7XG4gICAgICAgICAgICB0aGlzLnVhcnRUeFBpbnMgPSBbLi4uRjRfVUFSVDJfVFgsIC4uLkY0X1VBUlRfVFhdO1xuICAgICAgICAgICAgdGhpcy51YXJ0UnhQaW5zID0gWy4uLkY0X1VBUlQyX1JYLCAuLi5GNF9VQVJUX1JYXTtcbiAgICAgICAgfVxuICAgICAgICB0cnkgeyB0aGlzLnNuYXBzaG90Q29tcEF0dHJzKGNvbXBvbmVudHNEZWYpOyB9IGNhdGNoIHsgLyogbmV2ZXIgYnJlYWtzIGNvbnN0cnVjdGlvbiAqLyB9XG4gICAgICAgIC8vIFVuaWZpZWQtZ2F0ZXdheSBFdGhlcm5ldCAoRjQwNy9GNDI5IG9ubHkg4oCUIEY0MDEvRjQxMSBoYXZlIG5vXG4gICAgICAgIC8vIEVUSCBzaWxpY29uKTogVFggdGFwIHJpZGVzIGNyZWF0ZS10aW1lIG9uVHgsIFJYIHZpYSBldGhJbmplY3QsXG4gICAgICAgIC8vIGxpbmsgZHJpdmVuIHVwIGF0IGJvb3QuIFJvb20gPSBydW4gc2Vzc2lvbklkIChzYW1lLXJ1biBMQU4pIG9yXG4gICAgICAgIC8vIGJvYXJkSWQgZmFsbGJhY2sgKGlzb2xhdGVkKS5cbiAgICAgICAgdHJ5IHsgdGhpcy5uZXRTZXNzaW9uSWQgPSBTdHJpbmcoKG9wdGlvbnMgYXMgYW55KT8uc2Vzc2lvbklkIHx8ICcnKS50cmltKCk7IH0gY2F0Y2ggeyB0aGlzLm5ldFNlc3Npb25JZCA9ICcnOyB9XG4gICAgICAgIHRyeSB7IHRoaXMubmV0R2F0ZXdheVVybCA9IFN0cmluZygob3B0aW9ucyBhcyBhbnkpPy5nYXRld2F5VXJsIHx8ICcnKS50cmltKCk7IH0gY2F0Y2ggeyB0aGlzLm5ldEdhdGV3YXlVcmwgPSAnJzsgfVxuICAgICAgICB2b2lkIHRoaXMuYm9vdCgnb3Blbmh3LXN0bTMyZjQnKTtcbiAgICB9XG5cbiAgICAvKiogVHJ1ZSB3aGVuIHRoaXMgY2hpcCBoYXMgRXRoZXJuZXQgc2lsaWNvbiAoRjQwNyBmYW1pbHkgKyBGNDI5KS4gKi9cbiAgICBwcml2YXRlIGdldCBmNEV0aENhcGFibGUoKTogYm9vbGVhbiB7XG4gICAgICAgIGNvbnN0IGMgPSBTdHJpbmcodGhpcy5jaGlwIHx8ICcnKS50b0xvd2VyQ2FzZSgpO1xuICAgICAgICByZXR1cm4gYy5pbmNsdWRlcygnNDA3JykgfHwgYy5pbmNsdWRlcygnNDI5Jyk7XG4gICAgfVxuXG4gICAgcHJpdmF0ZSBtYWtlRW5naW5lKCkge1xuICAgICAgICBjb25zdCBzZWxmID0gdGhpcztcbiAgICAgICAgY29uc3QgdHhRdWV1ZTogbnVtYmVyW10gPSBbXTtcbiAgICAgICAgY29uc3QgZ3Bpb1Vuc3ViczogQXJyYXk8KCkgPT4gdm9pZD4gPSBbXTtcbiAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICAgIGFzeW5jIGxvYWRGaXJtd2FyZShmaXJtd2FyZTogc3RyaW5nLCBfYm9hcmRUeXBlOiBzdHJpbmcpIHtcbiAgICAgICAgICAgICAgICAvLyBCcm93c2VyLXNhZmU6IHZlbmRvcmVkIGZhY2FkZSB1bmRlciBwdWJsaWMvdmVuZG9yICh0aGVcbiAgICAgICAgICAgICAgICAvLyBwYWNrYWdlIGVudHJ5IHVzZXMgbm9kZTpmczsgdGhlIHdvcmtlciBjYW4ndCBidW5kbGUgaXQpLlxuICAgICAgICAgICAgICAgIC8vIGltcG9ydEVuZ2luZSByZXNvbHZlcyB0aGUgU1RNMzJGMS1zdHlsZSBzdWJwYXRoIHdoZW4gdGhlXG4gICAgICAgICAgICAgICAgLy8gYnVuZGxlciBhbGxvd3MgaXQsIGVsc2UgdGhlIC92ZW5kb3IgVVJMIGF0IHJ1bnRpbWUuXG4gICAgICAgICAgICAgICAgY29uc3QgZW5naW5lTW9kOiBhbnkgPSBhd2FpdCBpbXBvcnRFbmdpbmUoXG4gICAgICAgICAgICAgICAgICAgICdzdG0zMmY0LWVtdS9zaXRlL3N0bTMyZjQuanMnLFxuICAgICAgICAgICAgICAgICAgICAnL3ZlbmRvci9ib2FyZC1lbmdpbmVzL3N0bTMyZjQtZW11L3NpdGUvc3RtMzJmNC5qcycsXG4gICAgICAgICAgICAgICAgKTtcbiAgICAgICAgICAgICAgICBjb25zdCBiaW5kaW5nc01vZDogYW55ID0gYXdhaXQgaW1wb3J0RW5naW5lKFxuICAgICAgICAgICAgICAgICAgICAnc3RtMzJmNC1lbXUvc2l0ZS92ZW5kb3Ivc3RtMzJfcGVyaXBoX3dhc20uanMnLFxuICAgICAgICAgICAgICAgICAgICAnL3ZlbmRvci9ib2FyZC1lbmdpbmVzL3N0bTMyZjQtZW11L3NpdGUvdmVuZG9yL3N0bTMyX3BlcmlwaF93YXNtLmpzJyxcbiAgICAgICAgICAgICAgICApO1xuICAgICAgICAgICAgICAgIGNvbnN0IHsgU1RNMzJGNCB9ID0gZW5naW5lTW9kID8/IHt9O1xuICAgICAgICAgICAgICAgIC8vIEJpbmRpbmdzOiB0aGUgd2FzbS1iaW5kZ2VuIGdsdWUgaXMgYSBOQU1FU1BBQ0UgaW1wb3J0XG4gICAgICAgICAgICAgICAgLy8gKGBpbXBvcnQgKiBhcyBiaW5kaW5nc2AsIGxpa2UgY2xpLm1qcy9pbmRleC5tanMpIOKAlCBOT1RcbiAgICAgICAgICAgICAgICAvLyAuZGVmYXVsdCAodGhhdCdzIGp1c3QgdGhlIF9fd2JnX2luaXQgZm47IGluaXRfc3ZkIGxpdmVzIG9uXG4gICAgICAgICAgICAgICAgLy8gdGhlIG5hbWVzcGFjZSBhbmQgb25seSBtYXRlcmlhbGl6ZXMgYWZ0ZXIgaW5pdCkuXG4gICAgICAgICAgICAgICAgY29uc3QgYmluZGluZ3MgPSBiaW5kaW5nc01vZDtcbiAgICAgICAgICAgICAgICAvLyBNb2RlbC1zaWRlIFNEIGhhbmRzaGFrZTogY29uZmlybSB0aGUgZXhwb3J0IGV4aXN0cyBvbiB0aGVcbiAgICAgICAgICAgICAgICAvLyBzZXJ2ZWQgYnVuZGxlIGJlZm9yZSBvbkJ5dGUgc3VwcHJlc3NlcyBKUyByZXBsaWVzIChvbGRcbiAgICAgICAgICAgICAgICAvLyBieXRlcyB3aXRob3V0IGl0IHdvdWxkIGhhbmcgdGhlIGNvcmUgb24gUlhORSBmb3JldmVyKS5cbiAgICAgICAgICAgICAgICB0cnkgeyAoc2VsZiBhcyBhbnkpLnNkTW9kZWxXYW50ZWQgPSBmYWxzZTtcbiAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5zZE1vZGVsTGl2ZSA9XG4gICAgICAgICAgICAgICAgICAgICAgICB0eXBlb2YgKGJpbmRpbmdzTW9kIGFzIGFueSk/LmFkZF9zcGlfc2RfY2FyZCA9PT0gJ2Z1bmN0aW9uJztcbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgdHJ5IHsgKHNlbGYgYXMgYW55KS5zZE1vZGVsTGl2ZSA9IGZhbHNlOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH0gfVxuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIChzZWxmIGFzIGFueSkuZjRSZkxpdmUgPVxuICAgICAgICAgICAgICAgICAgICAgICAgdHlwZW9mIChiaW5kaW5nc01vZCBhcyBhbnkpPy5hZGRfc3BpX3JlZ2ZpbGUgPT09ICdmdW5jdGlvbic7XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IHRyeSB7IChzZWxmIGFzIGFueSkuZjRSZkxpdmUgPSBmYWxzZTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH1cbiAgICAgICAgICAgICAgICBpZiAoIVNUTTMyRjQpIHtcbiAgICAgICAgICAgICAgICAgICAgY29uc29sZS53YXJuKCdbU3RtMzJmNFJ1bm5lcl0gZW5naW5lIHVuYXZhaWxhYmxlICh0ZXN0IGVudj8pIOKAlCBpZGxlLicpO1xuICAgICAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIC8vIEZldGNoIFNWRCArIHdhc20gYnl0ZXMgZnJvbSBwdWJsaWMvIHNvIHRoZSBmYWNhZGUgbmV2ZXJcbiAgICAgICAgICAgICAgICAvLyB0b3VjaGVzIHRoZSBmaWxlc3lzdGVtLiBTVkQgaXMgcGVyLWNoaXAgKHZlbmRvcmVkIDQwMS80MDcvXG4gICAgICAgICAgICAgICAgLy8gNDExLzQyOTsgNDA3dmUgc2hhcmVzIHRoZSA0MDcgU1ZEKTsgdGhlIHJvb3QgY29weSBpcyB0aGVcbiAgICAgICAgICAgICAgICAvLyBGNDA3IGZhbGxiYWNrIHdoZW4gdGhlIHBlci1jaGlwIGFzc2V0IGlzIG1pc3NpbmcuXG4gICAgICAgICAgICAgICAgbGV0IHN2ZFhtbDogc3RyaW5nIHwgdW5kZWZpbmVkO1xuICAgICAgICAgICAgICAgIGxldCB3YXNtQnl0ZXM6IFVpbnQ4QXJyYXkgfCB1bmRlZmluZWQ7XG4gICAgICAgICAgICAgICAgY29uc3Qgc3ZkTmFtZSA9IGY0U3ZkRm9yKHNlbGYuY2hpcCk7XG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgW3N2ZFJlcywgd2FzbVJlc10gPSBhd2FpdCBQcm9taXNlLmFsbChbXG4gICAgICAgICAgICAgICAgICAgICAgICBmZXRjaChgL3ZlbmRvci9ib2FyZC1lbmdpbmVzL3N0bTMyZjQtZW11L3NpdGUvdmVuZG9yLyR7c3ZkTmFtZX1gKS5jYXRjaCgoKSA9PiBudWxsKSxcbiAgICAgICAgICAgICAgICAgICAgICAgIGZldGNoKCcvd2FzbS9zdG0zMl9wZXJpcGhfd2FzbV9iZy53YXNtJykuY2F0Y2goKCkgPT4gbnVsbCksXG4gICAgICAgICAgICAgICAgICAgIF0pO1xuICAgICAgICAgICAgICAgICAgICBsZXQgcmVzID0gc3ZkUmVzICYmIHN2ZFJlcy5vayA/IHN2ZFJlcyA6IG51bGw7XG4gICAgICAgICAgICAgICAgICAgIGlmICghcmVzKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBjb25zdCBmYiA9IGF3YWl0IGZldGNoKGAvdmVuZG9yLyR7c3ZkTmFtZX1gKS5jYXRjaCgoKSA9PiBudWxsKTsgaWYgKGZiICYmIGZiLm9rKSByZXMgPSBmYjsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgaWYgKCFyZXMpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IGNvbnN0IGZiID0gYXdhaXQgZmV0Y2goJy92ZW5kb3Ivc3RtMzJmNDA3LnN2ZCcpLmNhdGNoKCgpID0+IG51bGwpOyBpZiAoZmIgJiYgZmIub2spIHJlcyA9IGZiOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICBpZiAocmVzKSBzdmRYbWwgPSBhd2FpdCByZXMudGV4dCgpO1xuICAgICAgICAgICAgICAgICAgICBpZiAod2FzbVJlcyAmJiB3YXNtUmVzLm9rKSB3YXNtQnl0ZXMgPSBuZXcgVWludDhBcnJheShhd2FpdCB3YXNtUmVzLmFycmF5QnVmZmVyKCkpO1xuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBmYWNhZGUgZmFsbHMgYmFjayB0byBidW5kbGVkIHJlc29sdXRpb24gKi8gfVxuICAgICAgICAgICAgICAgIC8vIFNUTTMyRjQuX2NyZWF0ZShvcHRzKTogb3B0cy5iaW5kaW5ncyBkZWZhdWx0cyBudWxsIChmaW5lIOKAlFxuICAgICAgICAgICAgICAgIC8vIHRoZSBlbXVsYXRvciBpbml0cyB3YXNtIHZpYSBiaW5kaW5ncy5kZWZhdWx0KHdhc21Jbml0KSksXG4gICAgICAgICAgICAgICAgLy8gb3B0cy5zdmRYbWwgd2lucyBvdmVyIHRoZSBub2RlOmZzIGZhbGxiYWNrLlxuICAgICAgICAgICAgICAgIC8vIHVhcnRBZGRyIChwYWNrYWdlIHNpdGUvZW11bGF0b3IuanMgb3B0LCBkZWZhdWx0IFVTQVJUMVxuICAgICAgICAgICAgICAgIC8vIDB4NDAwMTEwMDApOiBBcmR1aW5vIFNlcmlhbCBvbiBEaXNjbyBGNDA3VkcgaXMgVVNBUlQyXG4gICAgICAgICAgICAgICAgLy8gKDB4NDAwMDQ0MDAsIHBhY2thZ2Ugc2l0ZS9hcHAuanMgKyB0ZXN0X2FyZHVpbm9fYm9hcmRzLm1qcykuXG4gICAgICAgICAgICAgICAgLy8gUGFzc2luZyBpdCBtYWtlcyB1YXJ0X3J4X2J5dGUgaW5qZWN0aW9uIChzZW5kVWFydCAvXG4gICAgICAgICAgICAgICAgLy8gU2VyaWFsIFJYIGluIHRoZSBtb25pdG9yKSBoaXQgdGhlIGZpcm13YXJlJ3Mgb3duIHBvcnQ7XG4gICAgICAgICAgICAgICAgLy8gVFggY2FwdHVyZSBzdGF5cyBnbG9iYWwgKGdldF91YXJ0X291dHB1dCDihpIgdXNhcnQxLm9uRGF0YSkuXG4gICAgICAgICAgICAgICAgLy8gZW5hYmxlX2lycXMgKHBhY2thZ2Ugb3B0LCBkZWZhdWx0IGZhbHNlKTogUkVRVUlSRUQgZm9yXG4gICAgICAgICAgICAgICAgLy8gQXJkdWlubyBTZXJpYWwgVFggdG8gcmVhY2ggdGhlIHNoYXJlZCBidWZmZXIgYXQgYWxsIOKAlFxuICAgICAgICAgICAgICAgIC8vIHByb2JlZCBsaXZlIGluIHRoZSBzb3VyY2UgcmVwbzogd2l0aG91dCBpdCBnb3RMZW49MCBldmVuXG4gICAgICAgICAgICAgICAgLy8gd2l0aCB0aGUgcmlnaHQgdWFydEFkZHI7IHdpdGggaXQgSEVMTE9fRjRBIGZsb3dzIChtYXRjaGVzXG4gICAgICAgICAgICAgICAgLy8gdGhlIHBhY2thZ2UncyBvd24gdGVzdF9hcmR1aW5vX2JvYXJkcy5tanMgd2hpY2ggcGFzc2VzXG4gICAgICAgICAgICAgICAgLy8gZW5hYmxlX2lycXM6dHJ1ZSBmb3IgZXZlcnkgQXJkdWlubyBib2FyZCByb3cpLlxuICAgICAgICAgICAgICAgIGNvbnN0IHdpdGhBc3NldHM6IGFueSA9IHtcbiAgICAgICAgICAgICAgICAgICAgY2hpcDogc2VsZi5jaGlwLCBiaW5kaW5ncyxcbiAgICAgICAgICAgICAgICAgICAgdWFydF9hZGRyOiBmNFNlcmlhbFVzYXJ0KHNlbGYuY2hpcCkgPT09IDIgPyAweDQwMDA0NDAwIDogMHg0MDAxMTAwMCxcbiAgICAgICAgICAgICAgICAgICAgZW5hYmxlX2lycXM6IHRydWUsXG4gICAgICAgICAgICAgICAgfTtcbiAgICAgICAgICAgICAgICAvLyBUcmFuc2xhdGVkLWJsb2NrIGV4ZWN1dGlvbjogdGhlIG93bmVyIGJ1aWxkJ3MgZ2VuZXJhbFxuICAgICAgICAgICAgICAgIC8vIHNwZWVkIHdpbiAobG9vcCByZWdpb25zIHJ1biBhcyBjb21waWxlZCBXQVNNIGluc3RlYWQgb2ZcbiAgICAgICAgICAgICAgICAvLyBpbnRlcnByZXRlZDsgcGFnZSBNSVBTIH45NSAtPiB+MTcwIHdpdGggdGhlIDYwMCBnYXRlKS5cbiAgICAgICAgICAgICAgICAvLyBEZWZhdWx0IE9OOyBib2FyZCBhdHRyIGB0Yj1vZmZgIGlzIGFuIGVzY2FwZSBoYXRjaCBmb3JcbiAgICAgICAgICAgICAgICAvLyBwcmVzZXRzIHRoYXQgbmVlZCB0aGUgaW50ZXJwcmV0ZXItb25seSBwYXRoLlxuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IGJhdHRycyA9IHNlbGYuY29tcEF0dHJCeUlkPy5nZXQ/LihzZWxmLmJvYXJkSWQpIHx8IHt9O1xuICAgICAgICAgICAgICAgICAgICBjb25zdCB0YkF0dHIgPSBTdHJpbmcoKGJhdHRycyBhcyBhbnkpPy50YiA/PyAnJykudG9Mb3dlckNhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgdGJPZmYgPSB0YkF0dHIgPT09ICdvZmYnIHx8IHRiQXR0ciA9PT0gJzAnIHx8IHRiQXR0ciA9PT0gJ2ZhbHNlJztcbiAgICAgICAgICAgICAgICAgICAgaWYgKCF0Yk9mZikge1xuICAgICAgICAgICAgICAgICAgICAgICAgd2l0aEFzc2V0cy50YiA9IHRydWU7XG4gICAgICAgICAgICAgICAgICAgICAgICB3aXRoQXNzZXRzLnRiTWluUnVuID0gNjAwO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIHRiIGZsYWcgbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAgICAgICAgIC8vIFNESU8gY2FyZCBiaW5kIChuYXRpdmUgU0RJTyBjZWxsKTogYm9hcmQgYXR0ciBzZGlvPXRydWVcbiAgICAgICAgICAgICAgICAvLyAob3IgYmxvY2sgY291bnQpIGJpbmRzIGFuIGVyYXNlZCBjYXJkIGltYWdlIEFGVEVSIGluaXRcbiAgICAgICAgICAgICAgICAvLyAoc2lsaWNvbiBib290cyBzbG90LWVtcHR5IGJ5IGRlZmF1bHQg4oCUIG5ldmVyIGJpbmRcbiAgICAgICAgICAgICAgICAvLyB1bmNvbmRpdGlvbmFsbHkpLiBNaXJyb3JzIHRoZSBmYWNhZGUgc2Rpb0Jsb2NrcyBzdWdhci5cbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBiYXR0cnMgPSBzZWxmLmNvbXBBdHRyQnlJZD8uZ2V0Py4oc2VsZi5ib2FyZElkKSB8fCB7fTtcbiAgICAgICAgICAgICAgICAgICAgY29uc3Qgc2QgPSAoYmF0dHJzIGFzIGFueSk/LnNkaW87XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IG4gPSBzZCA9PT0gdHJ1ZSA/IDE2IDogTWF0aC5mbG9vcihOdW1iZXIoc2QpIHx8IDApO1xuICAgICAgICAgICAgICAgICAgICBpZiAobiA+IDApIHdpdGhBc3NldHMuc2Rpb0Jsb2NrcyA9IE1hdGgubWluKDEwMjQsIG4pO1xuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBjYXJkIGJpbmQgbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAgICAgICAgIGlmIChzdmRYbWwpIHdpdGhBc3NldHMuc3ZkWG1sID0gc3ZkWG1sO1xuICAgICAgICAgICAgICAgIGlmICh3YXNtQnl0ZXMpIHdpdGhBc3NldHMud2FzbUluaXQgPSB3YXNtQnl0ZXM7XG4gICAgICAgICAgICAgICAgLy8gU0QgRkFUIGltYWdlOiBmZXRjaCB0aGUgcHJlYnVpbHQgRkFUMTYgaW1hZ2Ugd2hlbiBhbiBTRFxuICAgICAgICAgICAgICAgIC8vIGNhcmQgaXMgb24gdGhlIGJ1cyAoYnVpbGRCdXNTcGVjcyBhdHRhY2hlcyBzcGlfc2Qgd2l0aFxuICAgICAgICAgICAgICAgIC8vIGNmZy5kYXRhKS4gUmVhZC1vbmx5IEZTIGNlbGwgYXNzZXJ0cyB0aGUgcHJlc2V0IGZpbGUuXG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgbGV0IHdhbnRTZCA9IGZhbHNlO1xuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChjb25zdCBpbnN0IG9mIHNlbGYuaW5zdGFuY2VzLnZhbHVlcygpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgdCA9IFN0cmluZygoaW5zdCBhcyBhbnkpPy50eXBlIHx8ICcnKS50b0xvd2VyQ2FzZSgpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmICh0ID09PSAnb3Blbmh3LXNkLWNhcmQnIHx8IHQuaW5jbHVkZXMoJ3NkX2NhcmQnKSB8fCB0LmluY2x1ZGVzKCctc2QnKSkgeyB3YW50U2QgPSB0cnVlOyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgaWYgKHdhbnRTZCkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgciA9IGF3YWl0IGZldGNoKCcvZmlybXdhcmUvc2QvZmF0MTYuaW1nJykuY2F0Y2goKCkgPT4gbnVsbCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAociAmJiByLm9rKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5zZEltYWdlQnl0ZXMgPSBuZXcgVWludDhBcnJheShhd2FpdCByLmFycmF5QnVmZmVyKCkpO1xuICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIHNkIGltYWdlIG5ldmVyIGJyZWFrcyBib290ICovIH1cbiAgICAgICAgICAgICAgICAvLyBJMkMvU1BJIGRldmljZSBzcGVjcyAocnVubmVyLW93bmVkIGJyaWRnZXMgdmlhXG4gICAgICAgICAgICAgICAgLy8gYnVzLWJyaWRnZS50cywgQVZSLWFkYXB0ZXIgcGF0dGVybikuIE9uZSBzcGVjIHBlciBvd25lZFxuICAgICAgICAgICAgICAgIC8vIHNsYXZlIGFkZHJlc3Mgb24gdGhlIGRlZmF1bHQgYnVzIChXaXJlPUkyQzEsXG4gICAgICAgICAgICAgICAgLy8gU1BJIGRpc3BsYXlzIHR5cGljYWxseSBTUEkxKTsgdGhlIGNvcmUgcm91dGVzIGVhY2hcbiAgICAgICAgICAgICAgICAvLyB0cmFuc2FjdGlvbiB0byBpdHMgYWRkcmVzcy1tYXRjaGVkIHNwZWMgcXVldWUuXG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgc2VsZi5idWlsZEJ1c1NwZWNzKHdpdGhBc3NldHMpO1xuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBicmlkZ2VzIG5ldmVyIGJyZWFrIGJvb3QgKi8gfVxuICAgICAgICAgICAgICAgIC8vIEVUSCBJUlEgZGVsaXZlcnkgKGNyZWF0ZS10aW1lKTogSVJRLWRyaXZlbiBndWVzdHNcbiAgICAgICAgICAgICAgICAvLyAoZXRoX2RoY3AvZXRoX3Rlc3Q6IEVUSF9JUlFIYW5kbGVyIG93bnMgaXRzIGZsYWdzKSBuZWVkXG4gICAgICAgICAgICAgICAgLy8gaXJxX2V0aCBzbyBSWCByYWlzZXMgSVJRNjE7IHBvbGxpbmcgZmlybXdhcmUgKGV0aF9odHRwKVxuICAgICAgICAgICAgICAgIC8vIG5lZWRzIGl0IG9mZi4gT3B0IGluIHZpYSBib2FyZCBhdHRyIGV0aElycT1vbiAoZGVmYXVsdFxuICAgICAgICAgICAgICAgIC8vIG9mZiBzbyBhbGwgZXhpc3RpbmcgY2VsbHMgYXJlIHVuYWZmZWN0ZWQpLlxuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IGJhdHRycyA9IHNlbGYuY29tcEF0dHJCeUlkPy5nZXQ/LihzZWxmLmJvYXJkSWQpIHx8IHt9O1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBldGhJcnFBdHRyID0gU3RyaW5nKChiYXR0cnMgYXMgYW55KT8uZXRoSXJxID8/ICcnKS50b0xvd2VyQ2FzZSgpO1xuICAgICAgICAgICAgICAgICAgICBjb25zdCB3YW50SXJxID0gKGV0aElycUF0dHIgPT09ICdvbicgfHwgZXRoSXJxQXR0ciA9PT0gJzEnIHx8IGV0aElycUF0dHIgPT09ICd0cnVlJyk7XG4gICAgICAgICAgICAgICAgICAgIGlmICh3YW50SXJxICYmIC80MDd8NDI5Ly50ZXN0KFN0cmluZyhzZWxmLmNoaXAgfHwgJycpKSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgKHdpdGhBc3NldHMgYXMgYW55KS5pcnFfZXRoID0gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpcnEgZmxhZyBuZXZlciBicmVha3MgYm9vdCAqLyB9XG4gICAgICAgICAgICAgICAgLy8gRXRoZXJuZXQgVFggdGFwIChjcmVhdGUtdGltZSBvbmx5IOKAlCB0aGUgZmFjYWRlIHBhc3Nlc1xuICAgICAgICAgICAgICAgIC8vIG9uVHggdGhyb3VnaCB0byBjcmVhdGVFbXVsYXRvcjsgdGhlcmUgaXMgbm8gcG9zdC1jcmVhdGVcbiAgICAgICAgICAgICAgICAvLyBob29rKS4gRnJhbWVzIHF1ZXVlIGZvciB0aGUgcGVyLWRyYWluIGdhdGV3YXkgcHVtcC5cbiAgICAgICAgICAgICAgICAvLyBRdWV1ZWQgb25seSB3aGlsZSB0aGUgbGluayBleGlzdHMgKHNldCBhdCBib290IGJlbG93KS5cbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAod2l0aEFzc2V0cyBhcyBhbnkpLm9uVHggPSAoZnJhbWU6IGFueSkgPT4ge1xuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoIXNlbGYubmV0TGluayB8fCAhZnJhbWUpIHJldHVybjtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCB1OCA9IGZyYW1lIGluc3RhbmNlb2YgVWludDhBcnJheSA/IGZyYW1lLnNsaWNlKCkgOiBuZXcgVWludDhBcnJheShmcmFtZSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHU4Lmxlbmd0aCA8IDE0IHx8IHU4Lmxlbmd0aCA+IDE2MDApIHJldHVybjtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBzZWxmLm5ldFR4LnB1c2godTgpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChzZWxmLm5ldFR4Lmxlbmd0aCA+IDI1Nikgc2VsZi5uZXRUeC5zaGlmdCgpO1xuICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIHRhcCBuZXZlciBicmVha3MgdGhlIHNpbSAqLyB9XG4gICAgICAgICAgICAgICAgICAgIH07XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIHRhcCBuZXZlciBicmVha3MgYm9vdCAqLyB9XG4gICAgICAgICAgICAgICAgLy8gRGlzcGxheS1jZWxsIG9ic2VydmF0aW9uIGJpbmRzIChEQ01JL1FTUEkvRlNNQyk6IGFuXG4gICAgICAgICAgICAgICAgLy8gb3Blbmh3LWx0ZGMtZGlzcGxheSBzaW5rIHdpdGggYSBgY2VsbGAgYXR0ciBzZWxlY3RzIHdoaWNoXG4gICAgICAgICAgICAgICAgLy8gZW5naW5lIHNvdXJjZSBmZWVkcyBpdC4gQWxsIHRocmVlIGJpbmRzIGFyZSBjcmVhdGUtdGltZVxuICAgICAgICAgICAgICAgIC8vIChzYW1lIHJ1bGUgYXMgdGhlIHBhY2thZ2UgU1BJL0ZTTUMgdGFwcyArIHRoZVxuICAgICAgICAgICAgICAgIC8vIHFzcGlJbWFnZS9jYW1lcmFGcmFtZSBzdWdhcnMpIGFuZCBpZGxlIHdoZW4gbm8gc2luayBhc2tzLlxuICAgICAgICAgICAgICAgIC8vIFBlci1ib290IGNlbGwgc3RhdGUgcmVzZXRzIGhlcmUgKGRyYWlucyBvbmx5IHJ1biBwb3N0LWJvb3QpLlxuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0RGNtaTsgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRRc3BpO1xuICAgICAgICAgICAgICAgICAgICBkZWxldGUgKHNlbGYgYXMgYW55KS5mNEZzbWM7IGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0U2FpRG9uZTsgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRTYWlBY2M7XG4gICAgICAgICAgICAgICAgICAgIGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0VGlja0RpdjsgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRUaWNrUmF3OyBkZWxldGUgKHNlbGYgYXMgYW55KS5mNFRpY2tBcHBsaWVkO1xuICAgICAgICAgICAgICAgICAgICBkZWxldGUgKHNlbGYgYXMgYW55KS5mNExhc3RBYnM7XG4gICAgICAgICAgICAgICAgICAgIGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0U2lua3M7IGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0UHdtSW5zdHM7IGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0RGh0UHJlc2VudDtcbiAgICAgICAgICAgICAgICAgICAgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRGaW5lUHJlc2VudDsgZGVsZXRlIChzZWxmIGFzIGFueSkuZjROZW9QcmVzZW50O1xuICAgICAgICAgICAgICAgICAgICBkZWxldGUgKHNlbGYgYXMgYW55KS5mNFNwaUZpbmU7IGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0STJjRmluZTsgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRJMmNCdXN5O1xuICAgICAgICAgICAgICAgICAgICBkZWxldGUgKHNlbGYgYXMgYW55KS5mNFJ0Y01pcnJvcjsgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRSdGNLZXk7IGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0RGh0RHJpdmU7XG4gICAgICAgICAgICAgICAgICAgIGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0RnRUb3VjaDsgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRGdEtleTtcbiAgICAgICAgICAgICAgICAgICAgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRSZkxpdmU7IGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0UmZXYW50ZWQ7XG4gICAgICAgICAgICAgICAgICAgIGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0U2FpVGljaztcbiAgICAgICAgICAgICAgICAgICAgZGVsZXRlIChzZWxmIGFzIGFueSkuZjROZWVkc0xldmVsOyBkZWxldGUgKHNlbGYgYXMgYW55KS5mNEFkY0xhc3Q7IGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0RHJhaW5Db3VudDtcbiAgICAgICAgICAgICAgICAgICAgbGV0IGNlbGwgPSAnJztcbiAgICAgICAgICAgICAgICAgICAgZm9yIChjb25zdCBpbnN0IG9mIHNlbGYuaW5zdGFuY2VzLnZhbHVlcygpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChTdHJpbmcoKGluc3QgYXMgYW55KT8udHlwZSB8fCAnJykudG9Mb3dlckNhc2UoKSA9PT0gJ29wZW5ody1sdGRjLWRpc3BsYXknKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNlbGwgPSBTdHJpbmcoKHNlbGYuY29tcEF0dHJCeUlkPy5nZXQ/LigoaW5zdCBhcyBhbnkpPy5pZCkgYXMgYW55KT8uY2VsbCB8fCAnJykudG9Mb3dlckNhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNENlbGwgPSBjZWxsO1xuICAgICAgICAgICAgICAgICAgICBpZiAoY2VsbCA9PT0gJ2RjbWknKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICB3aXRoQXNzZXRzLmNhbWVyYUZyYW1lID0geyB3aWR0aDogNCwgaGVpZ2h0OiA0LCBwaXhlbHM6IGY0RGNtaVBhdHRlcm4oKSB9O1xuICAgICAgICAgICAgICAgICAgICB9IGVsc2UgaWYgKGNlbGwgPT09ICdxc3BpJykge1xuICAgICAgICAgICAgICAgICAgICAgICAgd2l0aEFzc2V0cy5xc3BpSW1hZ2UgPSBmNFFzcGlJbWFnZSgpO1xuICAgICAgICAgICAgICAgICAgICB9IGVsc2UgaWYgKGNlbGwgPT09ICdmc21jJykge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZWQ6IGFueSA9ICh3aXRoQXNzZXRzLmV4dF9kZXZpY2VzID0gd2l0aEFzc2V0cy5leHRfZGV2aWNlcyB8fCB7fSk7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBkZXZzOiBhbnlbXSA9IChlZC5mc21jRGV2aWNlcyA9IGVkLmZzbWNEZXZpY2VzIHx8IFtdKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGRldnMucHVzaCh7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgYmFuazogMCxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBoYW5kbGVyOiAoZXZlbnRzOiBhbnksIHB1c2g6IGFueSkgPT4ge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBzZWxmLmZzbWNIYW5kbGVyKGV2ZW50cywgcHVzaCk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgICAgICAgICAgICB9KTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAvLyBTQUkgc3BlYWtlciByaW5nOiBvYnNlcnZhdGlvbiBwbHVtYmluZyBvbmx5IChubyBzaWxpY29uXG4gICAgICAgICAgICAgICAgICAgIC8vIHN0YXRlKSwgYWx3YXlzIG9uIOKAlCB0aGUgZHJhaW4gc2lkZSBvbmx5IGxvb2tzIHdoZW4gdGhlXG4gICAgICAgICAgICAgICAgICAgIC8vIGNhcHR1cmUgRklGTyBpcyBub24tZW1wdHksIHNvIGlkbGUgY29zdCBpcyBvbmUgc3RhdHVzXG4gICAgICAgICAgICAgICAgICAgIC8vIHJlYWQgcGVyIGRyYWluLlxuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZWQyOiBhbnkgPSAod2l0aEFzc2V0cy5leHRfZGV2aWNlcyA9IHdpdGhBc3NldHMuZXh0X2RldmljZXMgfHwge30pO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGVkMi5zcGVha2VyID09PSB1bmRlZmluZWQpIGVkMi5zcGVha2VyID0gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgIC8vIFNpbmsgcmVmczogaW5zdGFuY2VzIGFyZSBzdGF0aWMgcGVyIGJvb3Qg4oCUIHJlc29sdmUgb25jZVxuICAgICAgICAgICAgICAgICAgICAvLyBzbyBkcmFpbnMgbmV2ZXIgc2NhbiB0aGUgaW5zdGFuY2UgbWFwIChMVERDICsgVVNCICtcbiAgICAgICAgICAgICAgICAgICAgLy8gY2VsbCBzaW5rcywgUFdNIGxpc3RlbmVycywgb25lLXdpcmUgcHJlc2VuY2UpLlxuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgbGV0IGx0ZGNTaW5rOiBhbnkgPSBudWxsLCB1c2JTaW5rOiBhbnkgPSBudWxsLCBydGNNaXJyb3I6IGFueSA9IG51bGwsIGZ0VG91Y2g6IGFueSA9IG51bGw7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBwd21JbnN0czogYW55W10gPSBbXTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGxldCBkaHRQcmVzZW50ID0gZmFsc2U7XG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBVbmlmaWVkIGZpbmUtc3RlcHBpbmcgcHJlc2VuY2UgKHNlZSBmNEZpbmVFbmdhZ2VkKTpcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIGFueSB0aW1pbmctc2Vuc2l0aXZlIG1vZGVsIGNsYXNzIG9uIHRoZSBib2FyZC5cbiAgICAgICAgICAgICAgICAgICAgICAgIGxldCBmaW5lUHJlc2VudCA9IGZhbHNlO1xuICAgICAgICAgICAgICAgICAgICAgICAgbGV0IG5lb1ByZXNlbnQgPSBmYWxzZTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGZvciAoY29uc3QgaW5zdCBvZiBzZWxmLmluc3RhbmNlcy52YWx1ZXMoKSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHQgPSBTdHJpbmcoKGluc3QgYXMgYW55KT8udHlwZSB8fCAnJykudG9Mb3dlckNhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHQgPT09ICdvcGVuaHctbHRkYy1kaXNwbGF5JyAmJiAhbHRkY1NpbmspIGx0ZGNTaW5rID0gaW5zdDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZWxzZSBpZiAodCA9PT0gJ29wZW5ody11c2ItZGV2aWNlJyAmJiAhdXNiU2luaykgdXNiU2luayA9IGluc3Q7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGVsc2UgaWYgKCh0ID09PSAnb3Blbmh3LWRzMTMwNy1ydGMnIHx8IHQgPT09ICd3b2t3aS1kczEzMDctcnRjJykgJiYgIXJ0Y01pcnJvclxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgJiYgdHlwZW9mIChpbnN0IGFzIGFueSk/Lm9uSTJDV3JpdGVSZWdpc3RlciA9PT0gJ2Z1bmN0aW9uJykgcnRjTWlycm9yID0gaW5zdDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gRlQ1MzM2IHRvdWNoIGluc3RhbmNlIChyZWdmaWxlIG1pcnJvciBzb3VyY2UpLlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBCNyBhZGFwdGF0aW9uIHZzIHBhdGNoIHRleHQ6IGZvbGRlZCBpbnRvIHRoaXNcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gc2VsZi5pbnN0YW5jZXMgbG9vcCAocGF0Y2gncyBgdGhpcy5pbnN0YW5jZXNgXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIGhlcmUgd291bGQgYmUgdGhlIGVuZ2luZSBvYmplY3QsIG5vdCB0aGUgcnVubmVyKS5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZWxzZSBpZiAodCA9PT0gJ29wZW5ody1pbGk5MzQxLXRvdWNoJyAmJiAhZnRUb3VjaFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgJiYgdHlwZW9mIChpbnN0IGFzIGFueSk/LmZ0NTMzNlJlZ2lzdGVyID09PSAnZnVuY3Rpb24nKSBmdFRvdWNoID0gaW5zdDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmICh0eXBlb2YgKGluc3QgYXMgYW55KT8ub25QV00gPT09ICdmdW5jdGlvbidcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAmJiB0eXBlb2YgKGluc3QgYXMgYW55KT8uZ2V0UFdNUGluTmFtZXMgIT09ICdmdW5jdGlvbicpIHB3bUluc3RzLnB1c2goaW5zdCk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5pc1RyYW5zYWN0aW9uQWN0aXZlID09PSAnZnVuY3Rpb24nKSBkaHRQcmVzZW50ID0gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBhbnlGbiA9ICguLi5uczogc3RyaW5nW10pID0+IG5zLnNvbWUoKG4pID0+IHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5bbl0gPT09ICdmdW5jdGlvbicpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGFueUZuKCdnZXRQV01QaW5OYW1lcycsICdvbk9uZVdpcmVSZXNldCcsICdvbk5lb1BpeGVsRnJhbWUnLCAnb25JMkNTdGFydCcsICdvblNQSUJ5dGUnLCAnb25TUElCeXRlRXhjaGFuZ2UnKSkgZmluZVByZXNlbnQgPSB0cnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5vbk5lb1BpeGVsRnJhbWUgPT09ICdmdW5jdGlvbicpIG5lb1ByZXNlbnQgPSB0cnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHQuaW5jbHVkZXMoJ3VzYi1kZXZpY2UnKSkgZmluZVByZXNlbnQgPSB0cnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gUGluLXRpbWluZyBwYXJ0cyB3aXRoIG5vIHByb3RvY29sIGhvb2tzOlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gSEMtU1IwNCBlY2hvIHdpZHRocywgVE0xNjM3IGhhbGYtYml0cyBhbmRcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIHRoZSBIUDQwNjcgbXV4IFNJRyBwYXRoIGFsbCBhbGlhcyBhd2F5XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBhdCBjb2Fyc2Ugc2xpY2UgZ3JhbnVsYXJpdHkuXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAodC5pbmNsdWRlcygnaGMtc3IwNCcpIHx8IHQuaW5jbHVkZXMoJ3RtMTYzNycpIHx8IHQuaW5jbHVkZXMoJ2hwNDA2NycpKSBmaW5lUHJlc2VudCA9IHRydWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNFNpbmtzID0geyBsdGRjOiBsdGRjU2luaywgdXNiOiB1c2JTaW5rIH07XG4gICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLmY0RnRUb3VjaCA9IGZ0VG91Y2ggfHwgbnVsbDtcbiAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IGRlbGV0ZSAoc2VsZiBhcyBhbnkpLmY0RnRLZXk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNFJ0Y01pcnJvciA9IHJ0Y01pcnJvciB8fCBudWxsO1xuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgZGVsZXRlIChzZWxmIGFzIGFueSkuZjRSdGNLZXk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNFB3bUluc3RzID0gcHdtSW5zdHM7XG4gICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLmY0RGh0UHJlc2VudCA9IGRodFByZXNlbnQ7XG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBUYXAtc3BlYyBwcmVzZW5jZSBjb3VudHMgdG9vIChidWlsZEJ1c1NwZWNzIHJhblxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gZWFybGllciBpbiBsb2FkRmlybXdhcmUgYW5kIHNldCB0aGVzZSBmbGFncykuXG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmICgoc2VsZiBhcyBhbnkpLmY0STJjRmluZSB8fCAoc2VsZiBhcyBhbnkpLmY0U3BpRmluZSkgZmluZVByZXNlbnQgPSB0cnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBESFQtMjIga2VlcHMgaXRzIHR1bmVkIGNvYXJzZS1oYW5kb2ZmICsgZmluZS1vbi1cbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIHRyYW5zYWN0aW9uIHBhdGg6IGFsd2F5cy1maW5lIGJyb2tlIGl0cyBXQUtFXG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBuZWdvdGlhdGlvbiAobWVhc3VyZWQgTmFOIHgzIG9uIEY0MDcgd2l0aFxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gRFMxOEIyMC10cmlnZ2VyZWQgYWx3YXlzLWZpbmU7IHBhc3NlcyBvbiB0aGVcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIHR1bmVkIHBhdGgpLiBUYXAvbmVvcGl4ZWwgcHJlc2VuY2Ugc3RpbGwgd2lucy5cbiAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGRodFByZXNlbnQgJiYgIW5lb1ByZXNlbnQgJiYgIShzZWxmIGFzIGFueSkuZjRTcGlGaW5lICYmICEoc2VsZiBhcyBhbnkpLmY0STJjRmluZSkgZmluZVByZXNlbnQgPSBmYWxzZTtcbiAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNEZpbmVQcmVzZW50ID0gZmluZVByZXNlbnQ7XG4gICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLmY0TmVvUHJlc2VudCA9IG5lb1ByZXNlbnQ7XG4gICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAvLyBBREMgbmV0IGNhY2hlOiBuZXRzIGFyZSBzdGF0aWMgcGVyIGJvb3Qg4oCUIHJlc29sdmUgb25jZVxuICAgICAgICAgICAgICAgICAgICAvLyBoZXJlIHNvIHRoZSA4bXMgZHJhaW4gbmV2ZXIgc2NhbnMgcGluVG9OZXQuXG4gICAgICAgICAgICAgICAgICAgIHRyeSB7IHNlbGYuYnVpbGRBZGNDYWNoZSgpOyB9IGNhdGNoIHsgLyogY2FjaGUgbmV2ZXIgYnJlYWtzIGJvb3QgKi8gfVxuICAgICAgICAgICAgICAgICAgICAvLyBMZXZlbGluZyBnYXRlOiBsZXZlbFBhc3NpdmVOZXRzIGlzIGEgcHJvdmVuIG5vLW9wIHdoZW5cbiAgICAgICAgICAgICAgICAgICAgLy8gbm8gY29tcG9uZW50LW9ubHkgbmV0IGhhcyBhIHZvbHRhZ2UtY2FwYWJsZSBtZW1iZXJcbiAgICAgICAgICAgICAgICAgICAgLy8gKGV2ZXJ5IGFjdGlvbmFibGUgbmV0IHRvdWNoZXMgdGhlIGJvYXJkLCB3aGVyZSB0aGVcbiAgICAgICAgICAgICAgICAgICAgLy8gZW5naW5lIG93bnMgdGhlIGxldmVscykuIE5ldHMgKyBtZW1iZXJzIGFyZSBzdGF0aWMgcGVyXG4gICAgICAgICAgICAgICAgICAgIC8vIGJvb3QsIHNvIHJlc29sdmUgb25jZSBhbmQgc2tpcCB0aGUgcGVyLWRyYWluXG4gICAgICAgICAgICAgICAgICAgIC8vIE8ocGluVG9OZXQpIHJlZ3JvdXAgd2hlbiB0aGVyZSBpcyBub3RoaW5nIHRvIGxldmVsLlxuICAgICAgICAgICAgICAgICAgICAvLyBGYWlsLW9wZW4gKHRydWUpIOKAlCB0aGUgZ2F0ZSBvbmx5IGV2ZXIgU0tJUFMgYSBuby1vcC5cbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGxldCBuZWVkID0gZmFsc2U7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBzZWVuID0gbmV3IE1hcDxudW1iZXIsIHsgYm9hcmQ6IGJvb2xlYW47IGNhcDogYm9vbGVhbiB9PigpO1xuICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChjb25zdCBbbm9kZSwgbmV0SWRdIG9mICgoc2VsZiBhcyBhbnkpLnBpblRvTmV0IGFzIE1hcDxzdHJpbmcsIG51bWJlcj4pKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgbGV0IGUgPSBzZWVuLmdldChuZXRJZCk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKCFlKSB7IGUgPSB7IGJvYXJkOiBmYWxzZSwgY2FwOiBmYWxzZSB9OyBzZWVuLnNldChuZXRJZCwgZSk7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBzZXAgPSBub2RlLmluZGV4T2YoJzonKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoc2VwIDwgMCkgY29udGludWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKG5vZGUuc2xpY2UoMCwgc2VwKSA9PT0gKHNlbGYgYXMgYW55KS5ib2FyZElkKSB7IGUuYm9hcmQgPSB0cnVlOyBjb250aW51ZTsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGluc3QgPSAoc2VsZiBhcyBhbnkpLmluc3RhbmNlcy5nZXQobm9kZS5zbGljZSgwLCBzZXApKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGluc3QgJiYgdHlwZW9mIChpbnN0IGFzIGFueSk/LmdldFBpblZvbHRhZ2UgPT09ICdmdW5jdGlvbidcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICYmIHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5zZXRQaW5Wb2x0YWdlID09PSAnZnVuY3Rpb24nKSBlLmNhcCA9IHRydWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIG9uZSBub2RlIG5ldmVyIGJyZWFrcyB0aGUgZ2F0ZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICBmb3IgKGNvbnN0IGUgb2Ygc2Vlbi52YWx1ZXMoKSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmICghZS5ib2FyZCAmJiBlLmNhcCkgeyBuZWVkID0gdHJ1ZTsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIChzZWxmIGFzIGFueSkuZjROZWVkc0xldmVsID0gbmVlZDtcbiAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IHRyeSB7IChzZWxmIGFzIGFueSkuZjROZWVkc0xldmVsID0gdHJ1ZTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH1cbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogZGlzcGxheSBiaW5kcyBuZXZlciBicmVhayBib290ICovIH1cbiAgICAgICAgICAgICAgICBjb25zdCBzID0gU3RyaW5nKGZpcm13YXJlIHx8ICcnKS50cmltKCk7XG4gICAgICAgICAgICAgICAgY29uc3QgZGVjb2RlID0gKCk6IHsga2luZDogJ2VsZicgfCAnaGV4JyB8ICdiaW4nOyBkYXRhOiBVaW50OEFycmF5IHwgc3RyaW5nIH0gfCBudWxsID0+IHtcbiAgICAgICAgICAgICAgICAgICAgaWYgKCFzKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICAgICAgICAgICAgaWYgKHMuc3RhcnRzV2l0aCgnRUxGQkFTRTY0OicpKSByZXR1cm4geyBraW5kOiAnZWxmJywgZGF0YTogYjY0VG9VOChzLnNsaWNlKCdFTEZCQVNFNjQ6Jy5sZW5ndGgpKSB9O1xuICAgICAgICAgICAgICAgICAgICBpZiAocy5zdGFydHNXaXRoKCdVRjJCQVNFNjQ6JykpIHJldHVybiBudWxsO1xuICAgICAgICAgICAgICAgICAgICBpZiAocy5zdGFydHNXaXRoKCc6JykpIHJldHVybiB7IGtpbmQ6ICdoZXgnLCBkYXRhOiBzIH07XG4gICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCByYXcgPSBiNjRUb1U4KHMpO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHJhdy5sZW5ndGggPiA0ICYmIHJhd1swXSA9PT0gMHg3ZiAmJiByYXdbMV0gPT09IDB4NDUgJiYgcmF3WzJdID09PSAweDRjICYmIHJhd1szXSA9PT0gMHg0Nikge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHJldHVybiB7IGtpbmQ6ICdlbGYnLCBkYXRhOiByYXcgfTtcbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIHJldHVybiB7IGtpbmQ6ICdiaW4nLCBkYXRhOiByYXcgfTtcbiAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IHJldHVybiBudWxsOyB9XG4gICAgICAgICAgICAgICAgfTtcbiAgICAgICAgICAgICAgICBjb25zdCBmdzAgPSBkZWNvZGUoKTtcbiAgICAgICAgICAgICAgICAvLyBGSVhFREJJTjogc2VudGluZWwgKGJvYXJkIGBmaXJtd2FyZWAgYXR0ciBVUkwsIGUuZy4gdGhlXG4gICAgICAgICAgICAgICAgLy8gVVNCIENEQyBpbWFnZSk6IGZldGNoIHRoZSBjdXJhdGVkIGltYWdlIGFuZCBib290IGl0IGFzIGFcbiAgICAgICAgICAgICAgICAvLyByYXcgYXBwIGltYWdlLiBTYW1lIGZpcnN0LWZpcm13YXJlLXdpbnMgcnVsZSBhcyB0aGVcbiAgICAgICAgICAgICAgICAvLyBtaWNybzpiaXQgcGF0aDsgQXJkdWlubyBjb21waWxlIGlzIGJ5cGFzc2VkIG1haW4tdGhyZWFkLlxuICAgICAgICAgICAgICAgIGxldCBmdyA9IGZ3MDtcbiAgICAgICAgICAgICAgICBpZiAoIWZ3ICYmIHMuc3RhcnRzV2l0aCgnRklYRURCSU46JykpIHtcbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHVybCA9IHMuc2xpY2UoJ0ZJWEVEQklOOicubGVuZ3RoKS50cmltKCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCByID0gYXdhaXQgZmV0Y2godXJsKS5jYXRjaCgoKSA9PiBudWxsKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmIChyICYmIHIub2spIGZ3ID0geyBraW5kOiAnYmluJywgZGF0YTogbmV3IFVpbnQ4QXJyYXkoYXdhaXQgci5hcnJheUJ1ZmZlcigpKSB9O1xuICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogZmFsbHMgdGhyb3VnaCB0byBlbXB0eSBib290ICovIH1cbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgaWYgKCFmdykge1xuICAgICAgICAgICAgICAgICAgICBzZWxmLm1jdSA9IGF3YWl0IFNUTTMyRjQuX2NyZWF0ZSh3aXRoQXNzZXRzKTtcbiAgICAgICAgICAgICAgICB9IGVsc2UgaWYgKGZ3LmtpbmQgPT09ICdlbGYnKSB7XG4gICAgICAgICAgICAgICAgICAgIHNlbGYubWN1ID0gYXdhaXQgU1RNMzJGNC5mcm9tRUxGKGZ3LmRhdGEgYXMgVWludDhBcnJheSwgd2l0aEFzc2V0cyk7XG4gICAgICAgICAgICAgICAgfSBlbHNlIGlmIChmdy5raW5kID09PSAnaGV4Jykge1xuICAgICAgICAgICAgICAgICAgICBzZWxmLm1jdSA9IGF3YWl0IFNUTTMyRjQuZnJvbUhleChmdy5kYXRhIGFzIHN0cmluZywgd2l0aEFzc2V0cyk7XG4gICAgICAgICAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICAgICAgICAgICAgc2VsZi5tY3UgPSBhd2FpdCBTVE0zMkY0LmZyb21CaW4oZncuZGF0YSBhcyBVaW50OEFycmF5LCB3aXRoQXNzZXRzKTtcbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgdHJ5IHsgc2VsZi5tY3UudXNhcnQxLm9uRGF0YSA9IChiOiBudW1iZXIpID0+IHsgdHhRdWV1ZS5wdXNoKGIgJiAweGZmKTsgfTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgLy8gRXRoZXJuZXQgbGluayAocG9zdC1jcmVhdGUsIHByZS1zdGVwKTogRjQwNy9GNDI5IG9ubHkuXG4gICAgICAgICAgICAgICAgLy8gSGFybmVzcyBkcml2ZXMgdGhlIFBIWSBsaW5rIHVwIChCTVNSL1BIWVNUUyBmb2xsb3csIGxpa2VcbiAgICAgICAgICAgICAgICAvLyBzaWxpY29uKTsgZ2F0ZXdheSBXUyBjYXJyaWVzIFRYIG91dCAvIFJYIGluLiBPd25lciBwYXJpdHlcbiAgICAgICAgICAgICAgICAvLyAoc3RtMzItcGVyaXBoLXdhc20vcGtnL2NsaS5tanMpOiBpbmplY3QgUlggYmVmb3JlIGVhY2hcbiAgICAgICAgICAgICAgICAvLyBzdGVwIGJhdGNoLCBzZW5kIFRYIGFmdGVyLlxuICAgICAgICAgICAgICAgIHRyeSB7IHNlbGYuc3RhcnRGNE5ldExpbmsoKTsgfSBjYXRjaCB7IC8qIG5ldCBuZXZlciBicmVha3MgYm9vdCAqLyB9XG4gICAgICAgICAgICAgICAgLy8gRGlzY28gRjQwNyBTZXJpYWwgPSBVU0FSVDI6IHRoZSBwYWNrYWdlIFRYIHRhcCBpcyBnbG9iYWxcbiAgICAgICAgICAgICAgICAvLyAoZmVlZHMgdXNhcnQxLl9lbWl0IHJlZ2FyZGxlc3Mgb2YgcG9ydCksIHNvIHVzYXJ0MS5vbkRhdGFcbiAgICAgICAgICAgICAgICAvLyBhbHJlYWR5IGNhcnJpZXMgRGlzY28gYnl0ZXMgdG9vLiBIb29rIHVzYXJ0MiBhcyB3ZWxsIGZvclxuICAgICAgICAgICAgICAgIC8vIGZvcndhcmQtY29tcGF0OyBSWCBpbmplY3QgYmVsb3cgdGFyZ2V0cyB0aGUgYm9hcmQncyBwb3J0LlxuICAgICAgICAgICAgICAgIHRyeSB7IHNlbGYubWN1LnVzYXJ0Mi5vbkRhdGEgPSAoYjogbnVtYmVyKSA9PiB7IHR4UXVldWUucHVzaChiICYgMHhmZik7IH07IH0gY2F0Y2ggeyAvKiB1c2FydDEtb25seSAqLyB9XG4gICAgICAgICAgICAgICAgLy8gUk5HIGhvc3QgZW50cm9weTogdGhlIG1vZGVsIGNvbnN1bWVzIG9uZSBwb29sZWQgd29yZCBwZXJcbiAgICAgICAgICAgICAgICAvLyByZWdlbiAoRklGTzsgZW1wdHkgcG9vbCA9IGRldGVybWluaXN0aWMgTENHIGZhbGxiYWNrLCBzb1xuICAgICAgICAgICAgICAgIC8vIGFuIHVuc2VlZGVkIGd1ZXN0IHJlYWRzIGF0IG1vc3Qgb25lIGxpdmUgd29yZCkuIFNlZWQgT1NcbiAgICAgICAgICAgICAgICAvLyBlbnRyb3B5IGF0IGJvb3Q7IHRoZSBkcmFpbiB0b3BzIHVwIHdoaWxlIFJORyBzdGF5c1xuICAgICAgICAgICAgICAgIC8vIGVuYWJsZWQuIFNhbWUgaG9zdC1tYWNoaW5lIGNsYXNzIGFzIEFEQyBpbmplY3QuXG4gICAgICAgICAgICAgICAgdHJ5IHsgc2VsZi5mNFNlZWRSbmcoMTYpOyB9IGNhdGNoIHsgLyogc2VlZCBuZXZlciBicmVha3MgYm9vdCAqLyB9XG4gICAgICAgICAgICAgICAgc2VsZi5ob29rR3BpbyhncGlvVW5zdWJzKTtcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgICBzdGVwQnVkZ2V0KGJ1ZGdldDogbnVtYmVyKTogbnVtYmVyIHtcbiAgICAgICAgICAgICAgICBpZiAoIXNlbGYubWN1KSByZXR1cm4gMDtcbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAvLyBBZGFwdGl2ZSBxdWFudGEgZm9yIFNQSSBNSVNPIHRpbWluZzogdGhlIGVuZ2luZSBwb3BzXG4gICAgICAgICAgICAgICAgICAgIC8vIHRoZSBNSVNPIHF1ZXVlIERVUklORyB0aGUgdHJhbnNmZXIgYnV0IG91ciBtb2RlbFxuICAgICAgICAgICAgICAgICAgICAvLyByZXNwb25zZXMgb25seSBsYW5kIHZpYSBwb3N0LWRyYWluIG9uQnl0ZSBwdXNoZXMuIE9uZVxuICAgICAgICAgICAgICAgICAgICAvLyBjb2Fyc2UgZXhlY3V0ZSgpIHBlciB0aWNrIHN0YXJ2ZXMgZXZlcnkgcmVhZCAod2hvbGVcbiAgICAgICAgICAgICAgICAgICAgLy8gdHJhbnNhY3Rpb25zIGNvbXBsZXRlIGJlZm9yZSB0aGUgZmlyc3QgcHVzaCkuIFdoaWxlXG4gICAgICAgICAgICAgICAgICAgIC8vIFNQSSB0cmFmZmljIGZsb3dzLCBzdGVwIGluIHNtYWxsIHNsaWNlcyBzbyBkcmFpbnNcbiAgICAgICAgICAgICAgICAgICAgLy8gaW50ZXJsZWF2ZSBtaWQtdHJhbnNhY3Rpb24gKGZldy1ieXRlcyBsYWcsIGluc2lkZSB0aGVcbiAgICAgICAgICAgICAgICAgICAgLy8gU0QgUjEvUjcgc2NhbiB3aW5kb3dzKTsgb3RoZXJ3aXNlIGZ1bGwgYnVkZ2V0LlxuICAgICAgICAgICAgICAgICAgICBjb25zdCB0b3RhbCA9IE1hdGgubWF4KDEsIE1hdGguZmxvb3IoYnVkZ2V0KSk7XG4gICAgICAgICAgICAgICAgICAgIC8vIERIVCBiaXQtc2xvdCBnYXRlIChQNCk6IHdoaWxlIGEgREhULTIyIHRyYW5zYWN0aW9uXG4gICAgICAgICAgICAgICAgICAgIC8vIGlzIGFjdGl2ZSwgY29hcnNlIGJhdGNoZXMgcXVhbnRpemUgdGhlIDI4LzcwdXMgZGF0YVxuICAgICAgICAgICAgICAgICAgICAvLyBzbG90cyDigJQgc2xpY2UgKyBkcmFpbiBtaWQtdGljayAoc2VlIHN0ZXBEaHRGaW5lKS5cbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmICgoc2VsZiBhcyBhbnkpLmRodEZpbmVFbmdhZ2VkPy4oKSkgcmV0dXJuIChzZWxmIGFzIGFueSkuc3RlcERodEZpbmUodG90YWwpO1xuICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogZ2F0ZSBuZXZlciBicmVha3Mgc3RlcHBpbmcgKi8gfVxuICAgICAgICAgICAgICAgICAgICAvLyBJMkMtYnVzeSBnYXRlOiBiZXR3ZWVuIHRhcCBTVEFSVCBhbmQgU1RPUCwgc2xpY2UgYXRcbiAgICAgICAgICAgICAgICAgICAgLy8gNjQgaW5zdHIgc28gZmFjYWRlIGZpbGxzIGxhbmQgYmV0d2VlbiB0aGUgZ3Vlc3Qnc1xuICAgICAgICAgICAgICAgICAgICAvLyBBRERSIHBoYXNlIGFuZCBEUiByZWFkcyAoNTEyIHN0aWxsIGxvc2VzIHRoYXQgcmFjZTpcbiAgICAgICAgICAgICAgICAgICAgLy8gQk1QX0lEIHN0YXllZCBGRiBjb2xkLWZpcnN0LWJ5dGUgYXQgNTEyKS5cbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmICgoc2VsZiBhcyBhbnkpLmY0STJjQnVzeSkgcmV0dXJuIChzZWxmIGFzIGFueSkuc3RlcERodEZpbmUodG90YWwsIDY0KTtcbiAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGdhdGUgbmV2ZXIgYnJlYWtzIHN0ZXBwaW5nICovIH1cbiAgICAgICAgICAgICAgICAgICAgLy8gVW5pZmllZCBmaW5lIGdhdGUgKHNlZSBmNEZpbmVFbmdhZ2VkKTogcHJlc2VuY2UtY2FjaGVkXG4gICAgICAgICAgICAgICAgICAgIC8vIHRpbWluZy1zZW5zaXRpdmUgbW9kZWxzIHNsaWNlIGF0IDUxMiAoNjQgZm9yIE5lb1BpeGVsKS5cbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmICgoc2VsZiBhcyBhbnkpLmY0RmluZUVuZ2FnZWQ/LigpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3Qgc2wgPSAoc2VsZiBhcyBhbnkpLmY0TmVvUHJlc2VudCA/IDE2IDogNTEyO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHJldHVybiAoc2VsZiBhcyBhbnkpLnN0ZXBEaHRGaW5lKHRvdGFsLCBzbCk7XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBnYXRlIG5ldmVyIGJyZWFrcyBzdGVwcGluZyAqLyB9XG4gICAgICAgICAgICAgICAgICAgIGlmICghKChzZWxmIGFzIGFueSkuZjRTcGlIb3QgPiAwKSB8fCB0b3RhbCA8PSA1MTIpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIENvYXJzZSBwYXRoIHdpdGggbWlkLXRpY2sgV0FLRSBoYW5kb2ZmIHdoZW4gYVxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gb25lLXdpcmUgbW9kZWwgaXMgb24gdGhlIGJvYXJkOiBhIHNpbmdsZSBjb2Fyc2VcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIGV4ZWN1dGUgd291bGQgY29sbGFwc2UgdGhlIFdBS0UgTE9XIGR1cmF0aW9uXG4gICAgICAgICAgICAgICAgICAgICAgICAvLyAoYm90aCBlZGdlcyBsYW5kIGluIG9uZSB0aWNrIHdpdGggb25lIHN0YW1wKS5cbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIENodW5rIGludG8gMjBLIG5hdGl2ZSBiYXRjaGVzIGFuZCBmbGlwIHRvIGZpbmVcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIHNsaWNpbmcgdGhlIG1vbWVudCB0aGUgbW9kZWwgZW5nYWdlcy4gRmFzdCBwYXRoXG4gICAgICAgICAgICAgICAgICAgICAgICAvLyAobm8gREhUIG9uIGJvYXJkKSBzdGF5cyBhIHNpbmdsZSBleGVjdXRlLlxuICAgICAgICAgICAgICAgICAgICAgICAgbGV0IGhhc0RodCA9IGZhbHNlO1xuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgaGFzRGh0ID0gISEoc2VsZiBhcyBhbnkpLmRodFByZXNlbnQ/LigpOyB9IGNhdGNoIHsgaGFzRGh0ID0gZmFsc2U7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgIGlmICghaGFzRGh0KSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgcmV0dXJuIChzZWxmIGFzIGFueSkuc3RlcENvYXJzZUNodW5rZWQodG90YWwpO1xuICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgbGV0IGNvYXJzZURvbmUgPSAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgbGV0IHJlbWFpbmluZyA9IHRvdGFsO1xuICAgICAgICAgICAgICAgICAgICAgICAgd2hpbGUgKHJlbWFpbmluZyA+IDApIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBjID0gTWF0aC5taW4oMjAwMDAsIHJlbWFpbmluZyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgbGV0IHI6IGFueSA9IG51bGw7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgciA9IHNlbGYubWN1LmV4ZWN1dGUoYyk7IH0gY2F0Y2ggeyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvYXJzZURvbmUgKz0gc2VsZi5mNERlbHRhKE51bWJlcihyPy5pbnN0Q291bnQpLCBjKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICByZW1haW5pbmcgLT0gYztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAocj8uc3RvcHBlZCkgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gTWlkLWNodW5rIERIVCBwb2xsOiB0aGUgZW5naW5lIGdwaW8gaG9va3MgYXJlXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gb25lLXNob3QsIHNvIGEgcGVyLXRpY2sgcG9sbCBhbGlhc2VzIHRoZSAybXNcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBXQUtFIExPVyBhd2F5ICg4bXMgd2FsbCDiiYggNTBtcyBndWVzdCkuIFBvbGxpbmdcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBwZXIgMjBLIGNodW5rICgxMjB1cyBndWVzdCkgY2F0Y2hlcyBXQUtFICtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyByZWxlYXNlIGluc2lkZSBmaXJtd2FyZSB0aW1lb3V0czsgZW5nYWdlbWVudFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIHRoZW4gZmxpcHMgdG8gNTEyLWluc3RyIGZpbmUgc2xpY2luZyBiZWxvdy5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyAoc2VsZiBhcyBhbnkpLnBvbGxHcGlvQmlkaXJlY3Rpb25hbCgpOyB9IGNhdGNoIHsgLyogcG9sbCBuZXZlciBicmVha3Mgc3RlcHBpbmcgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChyZW1haW5pbmcgPiAwICYmIChzZWxmIGFzIGFueSkuZGh0RmluZUVuZ2FnZWQ/LigpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyAoc2VsZiBhcyBhbnkpLnN0ZXBEaHRGaW5lKHJlbWFpbmluZyk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgcmVtYWluaW5nID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGdhdGUgbmV2ZXIgYnJlYWtzIHN0ZXBwaW5nICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIHJldHVybiBjb2Fyc2VEb25lIHx8IDA7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNFNwaUhvdC0tO1xuICAgICAgICAgICAgICAgICAgICBsZXQgZG9uZSA9IDA7XG4gICAgICAgICAgICAgICAgICAgIGxldCBndWFyZGVkID0gMDtcbiAgICAgICAgICAgICAgICAgICAgd2hpbGUgKGRvbmUgPCB0b3RhbCAmJiBndWFyZGVkIDwgMjA0OCkge1xuICAgICAgICAgICAgICAgICAgICAgICAgZ3VhcmRlZCsrO1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgY2h1bmsgPSBNYXRoLm1pbig1MTIsIHRvdGFsIC0gZG9uZSk7XG4gICAgICAgICAgICAgICAgICAgICAgICBsZXQgc3RlcHBlZCA9IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHIgPSBzZWxmLm1jdS5leGVjdXRlKGNodW5rKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBzdGVwcGVkID0gc2VsZi5mNERlbHRhKE51bWJlcihyPy5pbnN0Q291bnQpLCBjaHVuayk7XG4gICAgICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgIGRvbmUgKz0gTWF0aC5tYXgoMSwgc3RlcHBlZCk7XG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBNaWQtdGljayBXQUtFOiBhIERIVCBlZGdlIGxhbmRlZCBpbiB0aGlzIHNsaWNlIOKAlFxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gaGFuZCB0aGUgcmVtYWluZGVyIHRvIGZpbmUgc2xpY2luZyBub3cgaW5zdGVhZCBvZlxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gd2FpdGluZyBmb3IgdGhlIG5leHQgdGljay5cbiAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKChkb25lIDwgdG90YWwpICYmIChzZWxmIGFzIGFueSkuZGh0RmluZUVuZ2FnZWQ/LigpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IChzZWxmIGFzIGFueSkuc3RlcERodEZpbmUodG90YWwgLSBkb25lKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBnYXRlIG5ldmVyIGJyZWFrcyBzdGVwcGluZyAqLyB9XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgcmV0dXJuIGRvbmUgfHwgMDtcbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgcmV0dXJuIDA7IH1cbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgICBkcmFpblVhcnRPdXQoKTogbnVtYmVyW10ge1xuICAgICAgICAgICAgICAgIC8vIEV0aGVybmV0IHB1bXAgKEY0MDcvRjQyOSk6IFRYIHF1ZXVlIOKGkiBnYXRld2F5IFdTLCBxdWV1ZWRcbiAgICAgICAgICAgICAgICAvLyBSWCDihpIgZXRoSW5qZWN0IChoZWFkLW9ubHkgRlMrTFMgZGVsaXZlcnkgYXQgbmV4dCBwb2xsKS5cbiAgICAgICAgICAgICAgICAvLyBDYXBwZWQgcGVyIGRyYWluOyBuZXZlciBicmVha3MgdGhlIGRyYWluLlxuICAgICAgICAgICAgICAgIHRyeSB7IHNlbGYucHVtcEY0TmV0TGluaygpOyB9IGNhdGNoIHsgLyogcHVtcCBuZXZlciBicmVha3MgZHJhaW4gKi8gfVxuICAgICAgICAgICAgICAgIC8vIE5ldCBsZXZlbGluZzogbW9kZWwtZHJpdmVuIHBpbnMgZmFuIG91dCBhY3Jvc3NcbiAgICAgICAgICAgICAgICAvLyBjb21wb25lbnQtb25seSBuZXRzIChlbmdpbmUgb3ducyBib2FyZCBuZXRzKS4gUGVyLWJvb3RcbiAgICAgICAgICAgICAgICAvLyBnYXRlIChmNE5lZWRzTGV2ZWwsIHJlc29sdmVkIGluIGxvYWRGaXJtd2FyZSk6IGEgYm9vdCB3aXRoXG4gICAgICAgICAgICAgICAgLy8gbm8gYWN0aW9uYWJsZSBuZXQgc2tpcHMgdGhlIHBlci1kcmFpbiBPKHBpblRvTmV0KSByZWdyb3VwIOKAlFxuICAgICAgICAgICAgICAgIC8vIHRoZSBjYWxsIGlzIGEgcHJvdmVuIG5vLW9wIHRoZXJlLiBGYWlsLW9wZW4gd2hpbGUgdW5kZWZpbmVkLlxuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGlmICgoc2VsZiBhcyBhbnkpLmY0TmVlZHNMZXZlbCAhPT0gZmFsc2UpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGxldmVsUGFzc2l2ZU5ldHMoc2VsZi5ib2FyZElkLCAoc2VsZiBhcyBhbnkpLnBpblRvTmV0LCBzZWxmLmluc3RhbmNlcyBhcyBhbnkpO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIG5ldmVyIGJyZWFrcyBkcmFpbiAqLyB9XG4gICAgICAgICAgICAgICAgLy8gRHJhaW4gY291bnRlciBmb3IgcmFyZS1ldmVudCBwb2xsIGNhZGVuY2VzIGJlbG93IChwd3JNb2RlOlxuICAgICAgICAgICAgICAgIC8vIEYxIGYxUHdyVGljayBwYXJpdHkg4oCUIGV2ZXJ5IDh0aCBkcmFpbiwgfjY0bXMgd2FsbCkuXG4gICAgICAgICAgICAgICAgdHJ5IHsgKHNlbGYgYXMgYW55KS5mNERyYWluQ291bnQgPSAoTnVtYmVyKChzZWxmIGFzIGFueSkuZjREcmFpbkNvdW50KSB8fCAwKSArIDE7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgIC8vIE5hdGl2ZeKGkkpTIFJUQyBtaXJyb3IgKHNlcnZlZC1wYXJ0aXRpb24gcmVhZCBhZGRyZXNzZXMpOlxuICAgICAgICAgICAgICAgIC8vIGtlZXBzIHRoZSBKUyBSVEMgY2xvY2sgdHJhY2tpbmcgdGhlIGd1ZXN0LXNldCB0aW1lLlxuICAgICAgICAgICAgICAgIHRyeSB7IChzZWxmIGFzIGFueSkuZHJhaW5SdGMoKTsgfSBjYXRjaCB7IC8qIG1pcnJvciBuZXZlciBicmVha3MgdGhlIGRyYWluICovIH1cbiAgICAgICAgICAgICAgICB0cnkgeyAoc2VsZiBhcyBhbnkpLmRyYWluRnQ1MzM2KCk7IH0gY2F0Y2ggeyAvKiBtaXJyb3IgbmV2ZXIgYnJlYWtzIHRoZSBkcmFpbiAqLyB9XG4gICAgICAgICAgICAgICAgLy8gUk5HIGVudHJvcHkgdG9wLXVwOiB3aGlsZSB0aGUgZ3Vlc3QgaG9sZHMgUk5HRU4sIGtlZXBcbiAgICAgICAgICAgICAgICAvLyDiiaU4IHdvcmRzIHBvb2xlZCAob25lIHdvcmQgcGVyIHJlZ2VuOyB0aGUgYm9vdCBzZWVkIGNvdmVyc1xuICAgICAgICAgICAgICAgIC8vIHNob3J0IHJlYWRzLCBzdXN0YWluZWQgcG9sbGluZyBkcmFpbnMgaXQpLiBHYXRlZCBvbiBSTkdFTlxuICAgICAgICAgICAgICAgIC8vIHNvIG5vbi1STkcgYm9vdHMgY29zdCB0d28gRkZJIHJlYWRzLCBub3RoaW5nIG1vcmUuXG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgZW11ID0gKHNlbGYgYXMgYW55KS5tY3U7XG4gICAgICAgICAgICAgICAgICAgIGlmIChlbXUgJiYgdHlwZW9mIGVtdS5wZXJpcGhSZWFkID09PSAnZnVuY3Rpb24nXG4gICAgICAgICAgICAgICAgICAgICAgICAmJiB0eXBlb2YgZW11LnJuZ0VudHJvcHlBdmFpbCA9PT0gJ2Z1bmN0aW9uJ1xuICAgICAgICAgICAgICAgICAgICAgICAgJiYgKChlbXUucGVyaXBoUmVhZCgweDUwMDYwODAwLCA0KSA+Pj4gMCkgJiAweDQpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoKE51bWJlcihlbXUucm5nRW50cm9weUF2YWlsKCkpIHx8IDApIDwgOCkgKHNlbGYgYXMgYW55KS5mNFNlZWRSbmcoOCk7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogdG9wLXVwIG5ldmVyIGJyZWFrcyB0aGUgZHJhaW4gKi8gfVxuICAgICAgICAgICAgICAgIC8vIENsb2NrIHByZXNldCAodmlydHVhbCB0aW1lIGNvbXByZXNzaW9uKTogYm9hcmQgYXR0ciB0aWNrTUh6XG4gICAgICAgICAgICAgICAgLy8gKGUuZy4gMjQvNDIvODQgb24gYSAxNjhNSHogY2hpcCkgZGl2aWRlcyB0aGUgZ3Vlc3QgU3lzVGlja1xuICAgICAgICAgICAgICAgIC8vIHJlbG9hZCBzbyB2aXJ0dWFsIG1pbGxpc2Vjb25kcyBjb3N0IGZld2VyIGhvc3QgaW5zdHJ1Y3Rpb25zLlxuICAgICAgICAgICAgICAgIC8vIExPQUQgcmV3cml0ZSBhbG9uZSBpcyBub3QgZW5vdWdoIOKAlCB0aGUgbW9kZWwgbGF0Y2hlcyB0aGVcbiAgICAgICAgICAgICAgICAvLyBwZXJpb2Qgb24gQ1NSIHdyaXRlcyDigJQgc28gdGhlIGd1ZXN0IENTUiB2YWx1ZSBpcyByZXdyaXR0ZW5cbiAgICAgICAgICAgICAgICAvLyB2ZXJiYXRpbSB0byByZS1sYXRjaC4gUmUtYXBwbGllcyB3aGVuIHRoZSBndWVzdCByZWNvbmZpZ3VyZXNcbiAgICAgICAgICAgICAgICAvLyAoTE9BRCByZXR1cm5zIHRvIGEgZnVsbC1jbG9jayB2YWx1ZSk7IHRoZSBkaXZpZGVkIHZhbHVlIGlzXG4gICAgICAgICAgICAgICAgLy8gcmVtZW1iZXJlZCAoZjRUaWNrQXBwbGllZCkgc28gb3VyIG93biB3cml0ZSBpcyBuZXZlclxuICAgICAgICAgICAgICAgIC8vIHJlLWRpdmlkZWQgb24gdGhlIG5leHQgZHJhaW4uIEd1ZXN0IGJhdWQvdGltZXJcbiAgICAgICAgICAgICAgICAvLyBwcmVzY2FsZXJzIGFyZSB1bnRvdWNoZWQgKHVudGltZWQgaW4gb3VyIG1vZGVscyk7IFBXTSBmcmVxXG4gICAgICAgICAgICAgICAgLy8gdGVsZW1ldHJ5IGlzIHJlc2NhbGVkIGJlbG93LiBEZWZhdWx0IG9mZiAoZGl2PTEpLlxuICAgICAgICAgICAgICAgIC8vIFByZXNldHMgcGVyIGNoaXAgKHZpcnR1YWwtTUh6IGFzayDihpIgZGl2aWRlcik6IDQyOUAxODAg4oaSXG4gICAgICAgICAgICAgICAgLy8gOTAvNjAvNDUvMzYvMzAgKGRpdiAyLzMvNC81LzYpOyA0MDdAMTY4IOKGkiA4NC81Ni80Mi8yOC8yNC8yMVxuICAgICAgICAgICAgICAgIC8vIChkaXYgMi8zLzQvNi83LzgpOyA0MDFAODQg4oaSIDQyLzI4LzIxLzE0IChkaXYgMi8zLzQvNik7XG4gICAgICAgICAgICAgICAgLy8gNDExQDEwMCDihpIgNTAvMjUvMjAgKGRpdiAyLzQvNSkuIEFueSB3YW50IGluICgwLCBjaGlwTUh6KVxuICAgICAgICAgICAgICAgIC8vIHdvcmtzIChkaXYgPSByb3VuZChjaGlwTUh6L3dhbnQpKTsgZGl2IGNsYW1wcyBhdCAzMiDigJQgcGFzdFxuICAgICAgICAgICAgICAgIC8vIHRoYXQgdGhlIFN5c1RpY2sgc3Rvcm0gY29zdHMgbW9yZSBJU1ItZW50cnkgaG9zdCB0aW1lIHRoYW5cbiAgICAgICAgICAgICAgICAvLyB0aGUgY29tcHJlc3Npb24gc2F2ZXMuIERlZmF1bHQgb2ZmIChkaXY9MSkuXG4gICAgICAgICAgICAgICAgLy8gTk9URTogRFdUL21pY3JvcygpIGJ1c3ktbG9vcHMgc3RpbGwgYXNzdW1lIHRoZSBmdWxsIGNsb2NrIOKAlFxuICAgICAgICAgICAgICAgIC8vIGRvIG5vdCBjb21iaW5lIHRpY2tNSHogd2l0aCBtaWNyb3NlY29uZC1jcml0aWNhbCBmaXJtd2FyZS5cbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBsZXQgZGl2ID0gTnVtYmVyKChzZWxmIGFzIGFueSkuZjRUaWNrRGl2KSB8fCAwO1xuICAgICAgICAgICAgICAgICAgICBpZiAoIWRpdikge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgY2hpcE1IeiA9IC80MjkvLnRlc3Qoc2VsZi5jaGlwKSA/IDE4MCA6ICgvNDAxLy50ZXN0KHNlbGYuY2hpcCkgPyA4NCA6ICgvNDExLy50ZXN0KHNlbGYuY2hpcCkgPyAxMDAgOiAxNjgpKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGJhdHRycyA9IHNlbGYuY29tcEF0dHJCeUlkPy5nZXQ/LihzZWxmLmJvYXJkSWQpIHx8IHt9O1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3Qgd2FudCA9IE1hdGguZmxvb3IoTnVtYmVyKChiYXR0cnMgYXMgYW55KT8udGlja01IeikgfHwgMCk7XG4gICAgICAgICAgICAgICAgICAgICAgICBkaXYgPSAod2FudCA+IDAgJiYgd2FudCA8IGNoaXBNSHopID8gTWF0aC5taW4oMzIsIE1hdGgubWF4KDEsIE1hdGgucm91bmQoY2hpcE1IeiAvIHdhbnQpKSkgOiAxO1xuICAgICAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNFRpY2tEaXYgPSBkaXY7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgaWYgKGRpdiA+IDEpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGVtdSA9IChzZWxmLm1jdSBhcyBhbnkpO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGVtdSAmJiB0eXBlb2YgZW11LnBlcmlwaFJlYWQgPT09ICdmdW5jdGlvbicgJiYgdHlwZW9mIGVtdS5wZXJpcGhXcml0ZSA9PT0gJ2Z1bmN0aW9uJykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGxldCBjc3IgPSAwLCBsb2FkID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBjc3IgPSBlbXUucGVyaXBoUmVhZCgweEUwMDBFMDEwLCA0KSA+Pj4gMDsgbG9hZCA9IGVtdS5wZXJpcGhSZWFkKDB4RTAwMEUwMTQsIDQpID4+PiAwOyB9IGNhdGNoIHsgY3NyID0gMDsgbG9hZCA9IDA7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBsYXN0UmF3ID0gTnVtYmVyKChzZWxmIGFzIGFueSkuZjRUaWNrUmF3KSB8fCAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGxhc3RBcHBsaWVkID0gTnVtYmVyKChzZWxmIGFzIGFueSkuZjRUaWNrQXBwbGllZCkgfHwgMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBsYXN0QXBwbGllZCBpcyB0aGUgdmFsdWUgdGhpcyBkaXZpZGVyIHdyb3RlOiB3aXRob3V0XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gaXQgdGhlIG5leHQgZHJhaW4gd291bGQgcmVhZCBiYWNrIGl0cyBvd24gZGl2aWRlZFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIExPQUQgKHJlYWQteW91ci13cml0ZXMgcmVncykgYW5kIGRpdmlkZSBBR0FJTiDigJRcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBydW5hd2F5IHVudGlsIExPQUQgPD0gZGl2LiBBIGdlbnVpbmVseSBuZXcgZ3Vlc3RcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBMT0FEIGRpZmZlcnMgZnJvbSBib3RoIGN1cnNvcnMsIHNvIHJlY29uZmlnIHN0aWxsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gcmUtYXBwbGllcyBleGFjdGx5IG9uY2UuXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKChjc3IgJiAxKSAmJiBsb2FkID4gZGl2ICYmIGxvYWQgIT09IGxhc3RSYXcgJiYgbG9hZCAhPT0gbGFzdEFwcGxpZWQpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZGl2aWRlZCA9IE1hdGgubWF4KDEsIE1hdGguZmxvb3IobG9hZCAvIGRpdikpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLmY0VGlja1JhdyA9IGxvYWQ7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIChzZWxmIGFzIGFueSkuZjRUaWNrQXBwbGllZCA9IGRpdmlkZWQ7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbXUucGVyaXBoV3JpdGUoMHhFMDAwRTAxNCwgNCwgZGl2aWRlZCk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbXUucGVyaXBoV3JpdGUoMHhFMDAwRTAxMCwgNCwgY3NyID4+PiAwKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHRhZyA9IGBGNENMSzpkaXY9JHtkaXZ9IGA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBTb3VyY2UgJ3VhcnQwJywgTk9UIGEgcHJpdmF0ZSAnZjRjbGsnXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBzb3VyY2U6IHRoZSBtYXJrZXIgaXMgYSBzeW50aGV0aWMgYnl0ZVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gaW5qZWN0ZWQgSU5UTyB0aGlzIGJvYXJkJ3Mgc2VyaWFsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBjb25zb2xlLCBzbyBpdCBtdXN0IHNoYXJlIHRoZSBjb25zb2xlJ3NcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIGluZ3Jlc3Mgc3RyZWFtLiBUaGUgcGFnZSdzIHNlcmlhbFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gaW5ncmVzcyBhcmJpdHJhdGVzIE9ORSBzb3VyY2UgcGVyIGJvYXJkXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBwZXIgMjQwbXMgKHVzZVNlcmlhbEluZ3Jlc3M6IGEgY2h1bmtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIHdob3NlIHNvdXJjZSBkaWZmZXJzIGZyb20gdGhlIGxhc3RcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIGFjY2VwdGVkIG9uZSBpcyBEUk9QUEVEIGluc2lkZSB0aGF0XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyB3aW5kb3cpLiBXaXRoIGEgcHJpdmF0ZSBzb3VyY2UgdGhlXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBtYXJrZXIgZmxpcHBlZCB0aGUgYXJiaXRyYXRpb24gc3RhdGVcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIGFuZCB0aGUgYm9hcmQncyBPV04gZmlyc3Qgb3V0cHV0IHdhc1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gc2lsZW50bHkgZHJvcHBlZCDigJQgdGhlIEY0IGNsb2NrIGNlbGxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIGxvc3QgaXRzICdGNENMS19EUkFXTicgbGluZSBvbiBhIGxvYWRlZFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gYm94IGFuZCBmYWlsZWQgaW50ZXJtaXR0ZW50bHkuXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRhZy5sZW5ndGg7IGkrKykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IChzZWxmIGFzIGFueSkuZW1pdFR4Qnl0ZSh0YWcuY2hhckNvZGVBdChpKSwgJ3VhcnQwJyk7IH0gY2F0Y2ggeyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogY2xvY2sgcHJlc2V0IG5ldmVyIGJyZWFrcyB0aGUgZHJhaW4gKi8gfVxuICAgICAgICAgICAgICAgIC8vIFBXTSBvYnNlcnZlIHZpYSB0aGUgVElNMyBidXp6ZXIgdGFwIChmcmVxIEh6ICsgZHV0eVxuICAgICAgICAgICAgICAgIC8vIGZyYWN0aW9uLCByZWFkIGZyb20gbW9kZWxlZCB0aW1lciByZWdzKS4gRHJpdmVzIExFRFxuICAgICAgICAgICAgICAgIC8vIG1vZGVscyBzcGVha2luZyBvblBXTSAoY2FwYWJpbGl0eSBkZXRlY3Rpb24sIG5vXG4gICAgICAgICAgICAgICAgLy8gcGVyLXR5cGUgY29kZSkuXG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgYnV6eiA9IChzZWxmLm1jdSBhcyBhbnkpPy5idXp6ZXI7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IGR1dHkgPSBOdW1iZXIoYnV6ej8uZHV0eSkgfHwgMDtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgZnJlcSA9IE51bWJlcihidXp6Py5mcmVxKSB8fCAwO1xuICAgICAgICAgICAgICAgICAgICAvLyBDbG9jayBwcmVzZXQgcmVzY2FsZXMgd2FsbC10cnVlIGZyZXF1ZW5jaWVzOiB0aGUgdGltZXJcbiAgICAgICAgICAgICAgICAgICAgLy8gcmVncyBzdGlsbCBkZXNjcmliZSBmdWxsLWNsb2NrIHRpY2tzLlxuICAgICAgICAgICAgICAgICAgICBjb25zdCB0ZGl2ID0gTnVtYmVyKChzZWxmIGFzIGFueSkuZjRUaWNrRGl2KSB8fCAxO1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBmcmVxVHJ1ZSA9IHRkaXYgPiAxID8gZnJlcSAvIHRkaXYgOiBmcmVxO1xuICAgICAgICAgICAgICAgICAgICBpZiAoZHV0eSA+IDAgJiYgZnJlcVRydWUgPiAwKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBMaXN0ZW5lcnMgcmVzb2x2ZWQgb25jZSBwZXIgYm9vdCAoZjRQd21JbnN0cykg4oCUXG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBzYW1lIGNhcGFiaWxpdHkgZmlsdGVyLCBubyBwZXItZHJhaW4gbWFwIHNjYW4uXG4gICAgICAgICAgICAgICAgICAgICAgICBmb3IgKGNvbnN0IGluc3Qgb2Ygc2VsZi5mNFB3bUxpc3RlbmVycygpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHR5cGVvZiAoaW5zdCBhcyBhbnkpPy5vblBXTSAhPT0gJ2Z1bmN0aW9uJykgY29udGludWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmICh0eXBlb2YgKGluc3QgYXMgYW55KT8uZ2V0UFdNUGluTmFtZXMgPT09ICdmdW5jdGlvbicpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBmb3IgKGNvbnN0IHBuIG9mIFsnQScsICdBTk9ERScsICcrJ10pIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IChpbnN0IGFzIGFueSkub25QV00ocG4sIHsgZHV0eUN5Y2xlOiBNYXRoLm1heCgwLCBNYXRoLm1pbigxLCBkdXR5KSksIGZyZXF1ZW5jeUh6OiBmcmVxVHJ1ZSB9KTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogb25lIGluc3RhbmNlIG5ldmVyIGJyZWFrcyBwd20gKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gUFdNUHJvdG9jb2wtY2xhc3MgY29uc3VtZXJzIG9uIFRJTTNfQ0gxIChQQTYpIGdldFxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gdGhlIHNhbWUgdGFwIGFzIHNldHRsZWQgbWV0YSAocHVsc2VVcyBkZXJpdmVkKS5cbiAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IChzZWxmIGFzIGFueSkuZjRGZWVkVGFwUHdtPy4oTWF0aC5tYXgoMCwgTWF0aC5taW4oMSwgZHV0eSkpLCBmcmVxVHJ1ZSk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIFBXTSBvYnNlcnZlIG5ldmVyIGJyZWFrcyB0aGUgZHJhaW4gKi8gfVxuICAgICAgICAgICAgICAgIC8vIFBlci10aWNrIEFEQyBpbmplY3QgKGZhY2FkZSBzZXRBZGNDaGFubmVsLCByYXcgMTItYml0KTpcbiAgICAgICAgICAgICAgICAvLyBEaXNjbyBQQTAtNy9QQjAtMS9QQzAtNSBtYXAgdG8gQURDMTIzIGNoYW5uZWxzIDAtMTUuXG4gICAgICAgICAgICAgICAgLy8gTmV0cyBhcmUgcmVzb2x2ZWQgb25jZSBwZXIgYm9vdCAoYnVpbGRBZGNDYWNoZSkg4oCUIHRoZSBkcmFpblxuICAgICAgICAgICAgICAgIC8vIG9ubHkgd2Fsa3MgdGhlIGNhY2hlLCBubyBwaW5Ub05ldCBzY2FucyBpbiB0aGUgaG90IGxvb3AuXG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgbWN1ID0gc2VsZi5tY3UgYXMgYW55O1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBjYWNoZSA9IChzZWxmIGFzIGFueSkuZjRBZGNDYWNoZSBhcyBhbnk7XG4gICAgICAgICAgICAgICAgICAgIGlmIChtY3UgJiYgdHlwZW9mIG1jdS5zZXRBZGNDaGFubmVsID09PSAnZnVuY3Rpb24nICYmIGNhY2hlKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBmb3IgKGNvbnN0IHJ0IG9mIGNhY2hlLnJhaWxzIGFzIEFycmF5PHsgaW5zdDogYW55OyBubTogc3RyaW5nOyBuZXRJZDogbnVtYmVyIHwgdW5kZWZpbmVkIH0+KSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgbGV0IHYgPSAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyB2ID0gTnVtYmVyKHJ0Lmluc3Q/LmdldFBpblZvbHRhZ2U/LihydC5ubSkpIHx8IDA7IH0gY2F0Y2ggeyBjb250aW51ZTsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAodiA+IDAuMikgY29udGludWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChydC5uZXRJZCA9PT0gdW5kZWZpbmVkKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKChjYWNoZS5uZXRzV2l0aDNWMyBhcyBTZXQ8bnVtYmVyPikuaGFzKHJ0Lm5ldElkKSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgcnQuaW5zdD8uc2V0UGluVm9sdGFnZT8uKHJ0Lm5tLCAzLjMpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBvbmUgcmFpbCBuZXZlciBicmVha3MgdGhlIGRyYWluICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIGZvciAoY29uc3QgcmVjIG9mIGNhY2hlLnBpbnMgYXMgQXJyYXk8eyBwaW46IHN0cmluZzsgY2g6IG51bWJlcjsgbmV0SWQ6IG51bWJlciB8IHVuZGVmaW5lZCB9Pikge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGxldCB2b2x0czogbnVtYmVyIHwgbnVsbCA9IG51bGw7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChyZWMubmV0SWQgIT09IHVuZGVmaW5lZCkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZHIgPSAoY2FjaGUuZHJpdmVyc09uTmV0IGFzIE1hcDxudW1iZXIsIEFycmF5PHsgaW5zdDogYW55OyBwaW46IHN0cmluZyB9Pj4pLmdldChyZWMubmV0SWQpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGRyKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChjb25zdCBkIG9mIGRyKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCB2ID0gTnVtYmVyKGQuaW5zdD8uZ2V0UGluVm9sdGFnZT8uKGQucGluKSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoTnVtYmVyLmlzRmluaXRlKHYpKSB7IHZvbHRzID0gdjsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gREFDIGxvb3BiYWNrOiBubyBjb21wb25lbnQgZHJpdmVzIHRoaXMgbmV0LFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gYnV0IGl0IHRvdWNoZXMgYSBEQUMgb3V0cHV0IChQQTQ9Y2gxLFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gUEE1PWNoMikgd2hvc2UgY2hhbm5lbCBpcyBFTkFCTEVEIOKAlCBwb2xsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBET1IgZGlyZWN0bHkgKGNoYW5nZSBldmVudHMgbGFnIGFuZCBtaXNzXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyByZXNldC16ZXJvIHdyaXRlcykuIFVudG91Y2hlZCBEQUNzIChFTlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gY2xlYXIpIG5ldmVyIGRyaXZlIHRoZSBuZXQuXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAodm9sdHMgPT09IG51bGwpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBicCA9IChjYWNoZS5ib2FyZFBpbnNPbk5ldCBhcyBNYXA8bnVtYmVyLCBTZXQ8c3RyaW5nPj4pLmdldChyZWMubmV0SWQpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChicCAmJiAoYnAuaGFzKCdQQTQnKSB8fCBicC5oYXMoJ1BBNScpKSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZW11ID0gKHNlbGYubWN1IGFzIGFueSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBsZXQgY3IgPSAwLCBkMSA9IDAsIGQyID0gMCwgb2sgPSBmYWxzZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGVtdSAmJiB0eXBlb2YgZW11LnBlcmlwaFJlYWQgPT09ICdmdW5jdGlvbicpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY3IgPSBlbXUucGVyaXBoUmVhZCgweDQwMDA3NDAwLCA0KSA+Pj4gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZDEgPSBlbXUucGVyaXBoUmVhZCgweDQwMDA3NDJjLCA0KSA+Pj4gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZDIgPSBlbXUucGVyaXBoUmVhZCgweDQwMDA3NDMwLCA0KSA+Pj4gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgb2sgPSB0cnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyBvayA9IGZhbHNlOyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAob2spIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoYnAuaGFzKCdQQTQnKSAmJiAoY3IgJiAweDEpKSB2b2x0cyA9IChkMSAmIDB4ZmZmKSAvIDQwOTUgKiAzLjM7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZWxzZSBpZiAoYnAuaGFzKCdQQTUnKSAmJiAoY3IgJiAweDEwMDAwKSkgdm9sdHMgPSAoZDIgJiAweGZmZikgLyA0MDk1ICogMy4zO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogREFDIGJyaWRnZSBuZXZlciBicmVha3MgQURDICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHZvbHRzICE9PSBudWxsKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBDaGFuZ2UtZGVkdXA6IHRoZSBvdmVycmlkZSB0YWJsZSBpcyBhIHB1cmVcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIHZhbHVlIGxhdGNoIChlbmdpbmUgbGliLnJzXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBhZGNfc2V0X2NoYW5uZWxfdmFsdWUg4oaSIGFkY19zZXRfb3ZlcnJpZGUsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBubyBzaWRlIGVmZmVjdHMpLCBzbyByZXdyaXRpbmcgYW4gaWRlbnRpY2FsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBxdWFudGl6ZWQgdmFsdWUgb25seSBidXJucyBhIHN0cmluZy1jcm9zc2luZ1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gRkZJLiBHdWVzdCByZWFkcyBzZWUgdGhlIHNhbWUgdmFsdWUgZWl0aGVyXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyB3YXk7IGlkbGUgcG90cyBjb3N0IHplcm8gY3Jvc3NpbmdzLlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBxID0gTWF0aC5tYXgoMCwgTWF0aC5taW4oNDA5NSwgTWF0aC5yb3VuZCh2b2x0cyAvIDMuMyAqIDQwOTUpKSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgbGFzdCA9IChzZWxmIGFzIGFueSkuZjRBZGNMYXN0IGFzIFJlY29yZDxudW1iZXIsIG51bWJlcj4gfCB1bmRlZmluZWQ7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKCFsYXN0IHx8IGxhc3RbcmVjLmNoXSAhPT0gcSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBtY3Uuc2V0QWRjQ2hhbm5lbCgnQURDMScsIHJlYy5jaCwgcSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBtID0gKGxhc3QgfHwgKChzZWxmIGFzIGFueSkuZjRBZGNMYXN0ID0ge30pKSBhcyBSZWNvcmQ8bnVtYmVyLCBudW1iZXI+O1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgbVtyZWMuY2hdID0gcTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGNhY2hlIG5ldmVyIGJyZWFrcyBhZGMgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIG9uZSBwaW4gbmV2ZXIgYnJlYWtzIHRoZSBkcmFpbiAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogQURDIGluamVjdCBuZXZlciBicmVha3MgdGhlIGRyYWluICovIH1cbiAgICAgICAgICAgICAgICAvLyBMVERDIHNjYW5vdXQgcHVzaCAoRjQyOSBURlQgY2VsbCk6IHdoZW4gYW5cbiAgICAgICAgICAgICAgICAvLyBvcGVuaHctbHRkYy1kaXNwbGF5IHNpbmsgaXMgb24gdGhlIGJvYXJkLCBzbmFwc2hvdFxuICAgICAgICAgICAgICAgIC8vIERpc3BsYXkubHRkYygpIChnZW9tZXRyeSArIGd1ZXN0LVJBTSBwaXhlbHMpLCBjb252ZXJ0IHRvXG4gICAgICAgICAgICAgICAgLy8gcGFja2VkIDB4UlJHR0JCLCBwdXNoIG9uIGNoYW5nZSAofjVmcHMgdGhyb3R0bGU7IGhhc2hcbiAgICAgICAgICAgICAgICAvLyBmaXJzdCBzbyBpZGxlIGZyYW1lcyBjb3N0IG9uZSBzbmFwc2hvdCwgbm90IGEgY29udmVydCkuXG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgLy8gU2luayByZWYgcmVzb2x2ZWQgb25jZSBwZXIgYm9vdCAoZjRTaW5rcykg4oCUIG5vXG4gICAgICAgICAgICAgICAgICAgIC8vIHBlci1kcmFpbiBpbnN0YW5jZSBzY2FuOyBpZGVudGljYWwgb2JqZWN0IGVpdGhlciB3YXkuXG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHNpbms6IGFueSA9IHNlbGYuZjRTaW5rKCdsdGRjJyk7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IGRpc3AgPSAoc2VsZi5tY3UgYXMgYW55KT8uZGlzcGxheTtcbiAgICAgICAgICAgICAgICAgICAgaWYgKHNpbmsgJiYgZGlzcCAmJiB0eXBlb2YgZGlzcC5sdGRjID09PSAnZnVuY3Rpb24nKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBub3cgPSBEYXRlLm5vdygpO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKG5vdyAtIE51bWJlcigoc2VsZiBhcyBhbnkpLmY0THRkY0xhc3QgfHwgMCkgPiAyMDApIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLmY0THRkY0xhc3QgPSBub3c7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgbGV0IGZyOiBhbnkgPSBudWxsO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IGZyID0gZGlzcC5sdGRjKCk7IH0gY2F0Y2ggeyBmciA9IG51bGw7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoZnIgJiYgTnVtYmVyKGZyLncpID4gMCAmJiBOdW1iZXIoZnIuaCkgPiAwICYmIGZyLmZiKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IFcgPSBNYXRoLmZsb29yKE51bWJlcihmci53KSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IEggPSBNYXRoLmZsb29yKE51bWJlcihmci5oKSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChXID4gMCAmJiBIID4gMCAmJiBXICogSCA8PSA2NCAqIDEwMjQpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHJhdyA9IGZyLmZiIGFzIFVpbnQ4QXJyYXk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBsZXQgaHNoID0gKFcgKiAzMSArIEgpIHwgMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHN0ZXAgPSA2NDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgcmF3Lmxlbmd0aDsgaSArPSBzdGVwKSBoc2ggPSAoKGhzaCAqIDMzKSBeIHJhd1tpXSkgfCAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGhzaCAhPT0gTnVtYmVyKChzZWxmIGFzIGFueSkuZjRMdGRjSGFzaCkpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLmY0THRkY0hhc2ggPSBoc2g7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgbiA9IFcgKiBIO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHB4ID0gbmV3IEFycmF5KG4pO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChTdHJpbmcoZnIucGYgfHwgJycpLnRvVXBwZXJDYXNlKCkuc3RhcnRzV2l0aCgnUkdCNTY1JykpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBuOyBpKyspIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHYgPSAocmF3W2kgKiAyXSB8IChyYXdbaSAqIDIgKyAxXSA8PCA4KSkgJiAweGZmZmY7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCByNSA9ICh2ID4+IDExKSAmIDB4MWYsIGc2ID0gKHYgPj4gNSkgJiAweDNmLCBiNSA9IHYgJiAweDFmO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgcHhbaV0gPSAoKCgocjUgPDwgMykgfCAocjUgPj4gMikpIDw8IDE2KSB8ICgoKGc2IDw8IDIpIHwgKGc2ID4+IDQpKSA8PCA4KSB8ICgoYjUgPDwgMykgfCAoYjUgPj4gMikpKSA+Pj4gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgbjsgaSsrKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBweFtpXSA9ICgocmF3W2kgKiA0ICsgMl0gPDwgMTYpIHwgKHJhd1tpICogNCArIDFdIDw8IDgpIHwgcmF3W2kgKiA0XSkgPj4+IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgKHNpbmsgYXMgYW55KS5vblJnYkZyYW1lPy4oVywgSCwgcHgpOyB9IGNhdGNoIHsgLyogZnJhbWUgbmV2ZXIgYnJlYWtzIGRyYWluICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBMVERDIHB1c2ggbmV2ZXIgYnJlYWtzIHRoZSBkcmFpbiAqLyB9XG4gICAgICAgICAgICAgICAgLy8gVVNCIE9UR19GUyBob3N0IChDREMgY2VsbCk6IHdoZW4gYW4gb3Blbmh3LXVzYi1kZXZpY2VcbiAgICAgICAgICAgICAgICAvLyBzaW5rIGlzIG9uIHRoZSBib2FyZCwgcGxheSBob3N0IGFnYWluc3QgdGhlIGd1ZXN0IGRldmljZVxuICAgICAgICAgICAgICAgIC8vIHN0YWNrIOKAlCBidXMgcmVzZXQsIGVudW1lcmF0aW9uLCBDREMgbGluZSBjb2RpbmcsIGJ1bGtcbiAgICAgICAgICAgICAgICAvLyBlY2hvICh0aGUgZW5naW5lLXNpZGUgdGVzdF91c2IubWpzIHNlcXVlbmNlLCBkcml2ZW5cbiAgICAgICAgICAgICAgICAvLyBpbmNyZW1lbnRhbGx5OiBvbmUgaW5qZWN0IG9yIHN0YXR1cyBwb2xsIHBlciBkcmFpbjsgdGhlXG4gICAgICAgICAgICAgICAgLy8gZ3Vlc3QgcnVucyBiZXR3ZWVuIGRyYWlucykuIFJlcG9ydHMgbGluayBzdGF0ZSArIGVjaG9cbiAgICAgICAgICAgICAgICAvLyBieXRlcyB0byB0aGUgc2luayBhbmQgZW1pdHMgVVNCXyBtYXJrZXJzIGludG8gdGhlIHNlcmlhbFxuICAgICAgICAgICAgICAgIC8vIHN0cmVhbS4gSWRsZSBjb3N0IHdoZW4gaWRsZTogb25lIGluc3RhbmNlb2Ygc2Nhbi5cbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAvLyBTYW1lIHBlci1ib290IHNpbmsgcmVmIGFzIHRoZSBMVERDIHB1c2ggYWJvdmUuXG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHVzaW5rOiBhbnkgPSBzZWxmLmY0U2luaygndXNiJyk7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IG1jdTogYW55ID0gc2VsZi5tY3U7XG4gICAgICAgICAgICAgICAgICAgIGlmICh1c2luayAmJiBtY3UgJiYgdHlwZW9mIG1jdS51c2JJbmplY3RTZXR1cCA9PT0gJ2Z1bmN0aW9uJykge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3Qgc3Q6IGFueSA9ICgoc2VsZiBhcyBhbnkpLmY0VXNiID0gKHNlbGYgYXMgYW55KS5mNFVzYiB8fCB7IHBoYXNlOiAnaW5pdCcsIHdhaXRzOiAwLCByeDogMCwgZWNobzogJycsIGxpbms6ICcnIH0pO1xuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBsZXQgY2h1bmsgPSAnJztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBxbGVuID0gTWF0aC5taW4odHhRdWV1ZS5sZW5ndGgsIDEwMjQpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgcWxlbjsgaSsrKSBjaHVuayArPSBTdHJpbmcuZnJvbUNoYXJDb2RlKHR4UXVldWVbaV0gJiAweGZmKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoY2h1bmspIHN0LnVhcnQgPSAoU3RyaW5nKHN0LnVhcnQgfHwgJycpICsgY2h1bmspLnNsaWNlKC04MDAwKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBtYXJrZXJzIGFyZSBiZXN0LWVmZm9ydCAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCB1YXJ0OiBzdHJpbmcgPSBTdHJpbmcoc3QudWFydCB8fCAnJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBzYXkgPSAobGluZTogc3RyaW5nKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgdGFnID0gbGluZSArICdcXG4nO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRhZy5sZW5ndGg7IGkrKykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgKHNlbGYgYXMgYW55KS5lbWl0VHhCeXRlKHRhZy5jaGFyQ29kZUF0KGkpLCAndXNiaG9zdCcpOyB9IGNhdGNoIHsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgfTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHJlcG9ydCA9IChsaW5rOiBzdHJpbmcpID0+IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoc3QubGluayAhPT0gbGluayB8fCBzdC5yZXBSeCAhPT0gc3QucnggfHwgc3QucmVwRWNobyAhPT0gc3QuZWNobykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc3QubGluayA9IGxpbms7IHN0LnJlcFJ4ID0gc3Qucng7IHN0LnJlcEVjaG8gPSBzdC5lY2hvO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgKHVzaW5rIGFzIGFueSkub25Vc2JTdGF0ZT8uKGxpbmssIHN0LnJ4LCBzdC5lY2hvKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgfTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGZhaWwgPSAobXNnOiBzdHJpbmcpID0+IHsgc3QucGhhc2UgPSAnZGVhZCc7IHRyeSB7IHNheSgnVVNCX0hPU1Q6RkFJTCAnICsgbXNnKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH07XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCB0YWtlSW4gPSAoZXA6IG51bWJlcik6IG51bWJlcltdIHwgc3RyaW5nIHwgbnVsbCA9PiB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3Qgc3RhdHVzID0gTnVtYmVyKG1jdS51c2JJblN0YXR1cyhlcCkpIHx8IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChzdGF0dXMgPT09IDIpIHJldHVybiAnU1RBTEwnO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoc3RhdHVzID09PSAxKSByZXR1cm4gQXJyYXkuZnJvbShtY3UudXNiVGFrZUluKGVwKSB8fCBbXSkgYXMgbnVtYmVyW107XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgcmV0dXJuIG51bGw7XG4gICAgICAgICAgICAgICAgICAgICAgICB9O1xuICAgICAgICAgICAgICAgICAgICAgICAgbGV0IGp1c3RPdXQgPSBmYWxzZTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IG91dFpscCA9IChlcDogbnVtYmVyKSA9PiB7IGp1c3RPdXQgPSB0cnVlOyB0cnkgeyBtY3UudXNiSW5qZWN0T3V0KGVwLCBbXSk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB9O1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZXEgPSAoYTogbnVtYmVyW10sIGI6IG51bWJlcltdKSA9PiBhLmxlbmd0aCA9PT0gYi5sZW5ndGggJiYgYS5ldmVyeSgodiwgaSkgPT4gdiA9PT0gYltpXSk7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBIRUxMTyA9IFs3MiwgMTAxLCAxMDgsIDEwOCwgMTExLCA4NSwgODMsIDY2XTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IFdPUkxEID0gWzg3LCAxMTEsIDExNCwgMTA4LCAxMDAsIDMzLCAzMywgMzNdO1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgYnVtcCA9ICgpID0+IHsgc3Qud2FpdHMgPSBOdW1iZXIoc3Qud2FpdHMgfHwgMCkgKyAxOyByZXR1cm4gTnVtYmVyKHN0LndhaXRzKSA+IDMwMDA7IH07XG4gICAgICAgICAgICAgICAgICAgICAgICAvLyBQb3N0LWVudW1lcmF0aW9uIGxhdGNoIHdhdGNoOiBzYW1wbGUgR0lOVFNUUyBvblxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gdGhlIG5leHQgZHJhaW5zIHRvIGNhdGNoIEVOVU1ETkUgYmVpbmcgY2xlYXJlZFxuICAgICAgICAgICAgICAgICAgICAgICAgLy8gYWZ0ZXIgbGFuZGluZyAoYmlzZWN0aW5nIGluLWFwcCBlbnVtIHRpbWVvdXQpLlxuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHN0LnBoYXNlICE9PSAnaW5pdCcgJiYgc3QucGhhc2UgIT09ICd3YWl0UnN0JyAmJiBOdW1iZXIoc3QucmRiYWNrTiB8fCAwKSA8IDI1KSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgc3QucmRiYWNrTiA9IE51bWJlcihzdC5yZGJhY2tOIHx8IDApICsgMTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBjb25zb2xlLmxvZyhgW1VTQkRCR10gcmRiYWNrIyR7c3QucmRiYWNrTn0gcGhhc2U9JHtzdC5waGFzZX0gR0lOVFNUUz0weCR7KE51bWJlcihtY3UucmVhZDMyPy4oMHg1MDAwMDAxNCkpID4+PiAwKS50b1N0cmluZygxNil9YCk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZGJnID0gKG06IHN0cmluZykgPT4geyB0cnkgeyBjb25zb2xlLmxvZyhgW1VTQkRCR10gcGhhc2U9JHtzdC5waGFzZX0gd2FpdHM9JHtzdC53YWl0c30gJHttfWApOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH0gfTtcbiAgICAgICAgICAgICAgICAgICAgICAgIHJlcG9ydCh1YXJ0LmluY2x1ZGVzKCdVU0IgZW51bSBkb25lJykgPyAnZW51bWVyYXRlZCcgOiAoc3QucGhhc2UgPT09ICdpbml0JyB8fCBzdC5waGFzZSA9PT0gJ3dhaXRSc3QnID8gJ2luaXQnIDogJ3Jlc2V0JykpO1xuICAgICAgICAgICAgICAgICAgICAgICAgLy8gRHJhaW4gbG9vcCAocG9ydCBvZiBlbmdpbmUgdXNiaG9zdCBmaXggNzA3YmRjOCk6IGtlZXBcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIGFkdmFuY2luZyBwaGFzZXMgdGhhdCBhcmUgaW1tZWRpYXRlbHkgc2F0aXNmaWFibGUgaW5cbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIHRoaXMgZHJhaW4gaW5zdGVhZCBvZiBvbmUgcGhhc2UgcGVyIGRyYWluIOKAlCB0aGUgZ3Vlc3RcbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIHBvbGwgYnVkZ2V0cyAofjE0TSBpbnN0L2dhdGUpIGV4cGlyZSB1bmRlciBwZXItZHJhaW5cbiAgICAgICAgICAgICAgICAgICAgICAgIC8vIGxhdGVuY3kuIFN0b3AgYXQgYSBibG9ja2luZyBwaGFzZSwgYWZ0ZXIgYSBzdGF0dXMgT1VUXG4gICAgICAgICAgICAgICAgICAgICAgICAvLyAoZ3Vlc3QgcnhfZHJhaW4gbXVzdCBjb25zdW1lIGl0IGZpcnN0KSwgb3IgYXQgZGVhZC9kb25lLlxuICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChsZXQgZHJhaW4gPSAwOyBkcmFpbiA8IDI0OyBkcmFpbisrKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBiZWZvcmVQaGFzZSA9IHN0LnBoYXNlOyBqdXN0T3V0ID0gZmFsc2U7XG4gICAgICAgICAgICAgICAgICAgICAgICBzd2l0Y2ggKHN0LnBoYXNlKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY2FzZSAnaW5pdCc6XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmICh1YXJ0LmluY2x1ZGVzKCdVU0IgaW5pdCBkb25lJykpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IG1jdS51c2JSZXNldCgpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGRiZygnaW5pdCBtYXJrZXIgc2VlbiAtPiB1c2JSZXNldCBjYWxsZWQnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHNheSgnVVNCX0hPU1Q6cmVzZXQnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHN0LnBoYXNlID0gJ3dhaXRSc3QnOyBzdC53YWl0cyA9IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gZWxzZSBpZiAoYnVtcCgpKSBmYWlsKCdubyBpbml0IG1hcmtlcicpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBicmVhaztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYXNlICd3YWl0UnN0JzpcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHVhcnQuaW5jbHVkZXMoJ1VTQlJTVCcpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBtY3UudXNiRW51bWVyYXRlZCgpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IGRiZyhgVVNCUlNUIG1hcmtlciBzZWVuIC0+IHVzYkVudW1lcmF0ZWQgY2FsbGVkOyBHSU5UU1RTTm93PTB4JHsoTnVtYmVyKG1jdS5yZWFkMzI/LigweDUwMDAwMDE0KSkgPj4+IDApLnRvU3RyaW5nKDE2KX1gKTsgfSBjYXRjaCB7IGRiZygnVVNCUlNUIG1hcmtlciBzZWVuIC0+IHVzYkVudW1lcmF0ZWQgY2FsbGVkJyk7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHN0LnBoYXNlID0gJ3NldHVwRGV2Jzsgc3Qud2FpdHMgPSAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9IGVsc2UgaWYgKGJ1bXAoKSkgZmFpbCgnbm8gVVNCUlNUJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNhc2UgJ3NldHVwRGV2JzpcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgbWN1LnVzYkluamVjdFNldHVwKFsweDgwLCAweDA2LCAweDAwLCAweDAxLCAweDAwLCAweDAwLCAweDQwLCAweDAwXSk7IH0gY2F0Y2ggeyBmYWlsKCdzZXR1cCBpbmplY3QnKTsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc3QucGhhc2UgPSAndGFrZURldic7IHN0LndhaXRzID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY2FzZSAndGFrZURldic6IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgciA9IHRha2VJbigwKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHIgPT09ICdTVEFMTCcpIGZhaWwoJ1NUQUxMIG9uIGRldmljZSBkZXNjJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGVsc2UgaWYgKEFycmF5LmlzQXJyYXkocikpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChyWzFdICE9PSAxIHx8IHIubGVuZ3RoIDwgMTgpIGZhaWwoJ2JhZCBkZXZpY2UgZGVzYycpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZWxzZSB7IG91dFpscCgwKTsgc3QucGhhc2UgPSAnc2V0dXBDZmcnOyBzdC53YWl0cyA9IDA7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBlbHNlIGlmIChidW1wKCkpIGZhaWwoJ2RldmljZSBkZXNjIHRpbWVvdXQnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNhc2UgJ3NldHVwQ2ZnJzpcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgbWN1LnVzYkluamVjdFNldHVwKFsweDgwLCAweDA2LCAweDAwLCAweDAyLCAweDAwLCAweDAwLCAweEZGLCAweDAwXSk7IH0gY2F0Y2ggeyBmYWlsKCdzZXR1cCBpbmplY3QnKTsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc3QucGhhc2UgPSAndGFrZUNmZyc7IHN0LndhaXRzID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY2FzZSAndGFrZUNmZyc6IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgciA9IHRha2VJbigwKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHIgPT09ICdTVEFMTCcpIGZhaWwoJ1NUQUxMIG9uIGNvbmZpZyBkZXNjJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGVsc2UgaWYgKEFycmF5LmlzQXJyYXkocikpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHRvdGFsID0gKHJbMl0gfCAoclszXSA8PCA4KSkgPj4+IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoclsxXSAhPT0gMiB8fCB0b3RhbCAhPT0gNjcgfHwgci5sZW5ndGggIT09IDY3IHx8IHJbNF0gIT09IDIpIGZhaWwoJ2JhZCBjb25maWcgZGVzYycpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZWxzZSB7IG91dFpscCgwKTsgc3QucGhhc2UgPSAnc2V0dXBMYW5nJzsgc3Qud2FpdHMgPSAwOyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gZWxzZSBpZiAoYnVtcCgpKSBmYWlsKCdjb25maWcgZGVzYyB0aW1lb3V0Jyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYXNlICdzZXR1cExhbmcnOlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBtY3UudXNiSW5qZWN0U2V0dXAoWzB4ODAsIDB4MDYsIDB4MDAsIDB4MDMsIDB4MDAsIDB4MDAsIDB4RkYsIDB4MDBdKTsgfSBjYXRjaCB7IGZhaWwoJ3NldHVwIGluamVjdCcpOyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBzdC5waGFzZSA9ICd0YWtlTGFuZyc7IHN0LndhaXRzID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY2FzZSAndGFrZUxhbmcnOiB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHIgPSB0YWtlSW4oMCk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChyID09PSAnU1RBTEwnKSBmYWlsKCdTVEFMTCBvbiBsYW5nIHN0cmluZycpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbHNlIGlmIChBcnJheS5pc0FycmF5KHIpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoIWVxKHIuc2xpY2UoMCwgNCksIFs0LCAzLCA5LCA0XSkpIGZhaWwoJ2JhZCBsYW5nIHN0cmluZycpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZWxzZSB7IG91dFpscCgwKTsgc3QucGhhc2UgPSAnc2V0dXBTdGFsbCc7IHN0LndhaXRzID0gMDsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9IGVsc2UgaWYgKGJ1bXAoKSkgZmFpbCgnbGFuZyBzdHJpbmcgdGltZW91dCcpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBicmVhaztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY2FzZSAnc2V0dXBTdGFsbCc6XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IG1jdS51c2JJbmplY3RTZXR1cChbMHg4MCwgMHgwNiwgMHgwOSwgMHgwMywgMHgwMCwgMHgwMCwgMHhGRiwgMHgwMF0pOyB9IGNhdGNoIHsgZmFpbCgnc2V0dXAgaW5qZWN0Jyk7IGJyZWFrOyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHN0LnBoYXNlID0gJ3dhaXRTdGFsbCc7IHN0LndhaXRzID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY2FzZSAnd2FpdFN0YWxsJzoge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBsZXQgczAgPSAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBzMCA9IE51bWJlcihtY3UudXNiSW5TdGF0dXMoMCkpIHx8IDA7IH0gY2F0Y2ggeyBzMCA9IDA7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHMwID09PSAyIHx8IHVhcnQuaW5jbHVkZXMoJ1VTQiBzdGFsbCBzZXQnKSkgeyBzdC5waGFzZSA9ICd3YWl0U3RhbGxDbGVhcic7IHN0LndhaXRzID0gMDsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbHNlIGlmIChidW1wKCkpIGZhaWwoJ25vIFNUQUxMIG9uIG1pc3Npbmcgc3RyaW5nJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYXNlICd3YWl0U3RhbGxDbGVhcic6IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgbGV0IHNpID0gMCwgc28gPSAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBzaSA9IE51bWJlcihtY3UudXNiSW5TdGF0dXMoMCkpIHx8IDA7IHNvID0gTnVtYmVyKG1jdS51c2JPdXRTdGF0dXMoMCkpIHx8IDA7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAodWFydC5pbmNsdWRlcygnVVNCIHN0YWxsIGNsZWFyJykgJiYgc2kgIT09IDIgJiYgc28gIT09IDIpIHsgc3QucGhhc2UgPSAnc2V0dXBBZGRyJzsgc3Qud2FpdHMgPSAwOyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGVsc2UgaWYgKGJ1bXAoKSkgZmFpbCgnU1RBTEwgc3R1Y2snKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNhc2UgJ3NldHVwQWRkcic6XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IG1jdS51c2JJbmplY3RTZXR1cChbMHgwMCwgMHgwNSwgMHgwNSwgMHgwMCwgMHgwMCwgMHgwMCwgMHgwMCwgMHgwMF0pOyB9IGNhdGNoIHsgZmFpbCgnc2V0dXAgaW5qZWN0Jyk7IGJyZWFrOyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHN0LnBoYXNlID0gJ3Rha2VBZGRyJzsgc3Qud2FpdHMgPSAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBicmVhaztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYXNlICd0YWtlQWRkcic6IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgciA9IHRha2VJbigwKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKEFycmF5LmlzQXJyYXkocikpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChyLmxlbmd0aCAhPT0gMCkgZmFpbCgnU0VUX0FERFJFU1Mgc2hvdWxkIFpMUCcpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZWxzZSB7IHN0LnBoYXNlID0gJ3NldHVwQ2ZnMSc7IHN0LndhaXRzID0gMDsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9IGVsc2UgaWYgKGJ1bXAoKSkgZmFpbCgnU0VUX0FERFJFU1MgdGltZW91dCcpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBicmVhaztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY2FzZSAnc2V0dXBDZmcxJzpcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgbWN1LnVzYkluamVjdFNldHVwKFsweDAwLCAweDA5LCAweDAxLCAweDAwLCAweDAwLCAweDAwLCAweDAwLCAweDAwXSk7IH0gY2F0Y2ggeyBmYWlsKCdzZXR1cCBpbmplY3QnKTsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc3QucGhhc2UgPSAndGFrZUNmZzEnOyBzdC53YWl0cyA9IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNhc2UgJ3Rha2VDZmcxJzoge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCByID0gdGFrZUluKDApO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoQXJyYXkuaXNBcnJheShyKSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHIubGVuZ3RoICE9PSAwKSBmYWlsKCdTRVRfQ09ORklHVVJBVElPTiBzaG91bGQgWkxQJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbHNlIHsgc3QucGhhc2UgPSAnc2V0dXBMaW5lJzsgc3Qud2FpdHMgPSAwOyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gZWxzZSBpZiAoYnVtcCgpKSBmYWlsKCdTRVRfQ09ORklHVVJBVElPTiB0aW1lb3V0Jyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYXNlICdzZXR1cExpbmUnOlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBtY3UudXNiSW5qZWN0U2V0dXAoWzB4MjEsIDB4MjIsIDB4MDMsIDB4MDAsIDB4MDAsIDB4MDAsIDB4MDAsIDB4MDBdKTsgfSBjYXRjaCB7IGZhaWwoJ3NldHVwIGluamVjdCcpOyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBzdC5waGFzZSA9ICd0YWtlTGluZSc7IHN0LndhaXRzID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY2FzZSAndGFrZUxpbmUnOiB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHIgPSB0YWtlSW4oMCk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChBcnJheS5pc0FycmF5KHIpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoci5sZW5ndGggIT09IDApIGZhaWwoJ1NFVF9MSU5FX1NUQVRFIHNob3VsZCBaTFAnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGVsc2Uge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIG1jdS51c2JJbmplY3RTZXR1cChbMHgyMSwgMHgyMCwgMCwgMCwgNywgMCwgMCwgMF0pO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBtY3UudXNiSW5qZWN0T3V0KDAsIFsweDAwLCAweEMyLCAweDAxLCAweDAwLCAweDAwLCAweDAwLCAweDA4XSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IGZhaWwoJ2xpbmUgY29kaW5nIGluamVjdCcpOyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHN0LnBoYXNlID0gJ3Rha2VMaW5lRGF0YSc7IHN0LndhaXRzID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBlbHNlIGlmIChidW1wKCkpIGZhaWwoJ1NFVF9MSU5FX1NUQVRFIHRpbWVvdXQnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNhc2UgJ3Rha2VMaW5lRGF0YSc6IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgciA9IHRha2VJbigwKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKEFycmF5LmlzQXJyYXkocikpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChyLmxlbmd0aCAhPT0gMCkgZmFpbCgnU0VUX0xJTkVfQ09ESU5HIHN0YXR1cyBzaG91bGQgWkxQJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbHNlIHsgc3QucGhhc2UgPSAnZWNobzEnOyBzdC53YWl0cyA9IDA7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBlbHNlIGlmIChidW1wKCkpIGZhaWwoJ1NFVF9MSU5FX0NPRElORyB0aW1lb3V0Jyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYXNlICdlY2hvMSc6XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IG1jdS51c2JJbmplY3RPdXQoMSwgSEVMTE8pOyB9IGNhdGNoIHsgZmFpbCgnYnVsayBpbmplY3QnKTsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc3QucGhhc2UgPSAndGFrZUVjaG8xJzsgc3Qud2FpdHMgPSAwO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBicmVhaztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYXNlICd0YWtlRWNobzEnOiB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHIgPSB0YWtlSW4oMSk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChyID09PSAnU1RBTEwnKSBmYWlsKCdTVEFMTCBvbiBFUDEnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZWxzZSBpZiAoQXJyYXkuaXNBcnJheShyKSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKCFlcShyLCBIRUxMTykpIGZhaWwoJ2VjaG8xIG1pc21hdGNoJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbHNlIHsgc3QucnggPSBOdW1iZXIoc3QucnggfHwgMCkgKyA4OyBzdC5lY2hvID0gJ0hlbGxvVVNCJzsgc3QucGhhc2UgPSAnZWNobzInOyBzdC53YWl0cyA9IDA7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBlbHNlIGlmIChidW1wKCkpIGZhaWwoJ2VjaG8xIHRpbWVvdXQnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNhc2UgJ2VjaG8yJzpcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgbWN1LnVzYkluamVjdE91dCgxLCBXT1JMRCk7IH0gY2F0Y2ggeyBmYWlsKCdidWxrIGluamVjdCcpOyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBzdC5waGFzZSA9ICd0YWtlRWNobzInOyBzdC53YWl0cyA9IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNhc2UgJ3Rha2VFY2hvMic6IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgciA9IHRha2VJbigxKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHIgPT09ICdTVEFMTCcpIGZhaWwoJ1NUQUxMIG9uIEVQMScpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbHNlIGlmIChBcnJheS5pc0FycmF5KHIpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAoIWVxKHIsIFdPUkxEKSkgZmFpbCgnZWNobzIgbWlzbWF0Y2gnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGVsc2Uge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHN0LnJ4ID0gTnVtYmVyKHN0LnJ4IHx8IDApICsgODsgc3QuZWNobyA9ICdIZWxsb1VTQiBXb3JsZCEhISc7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc2F5KCdVU0JfRUNITzpQQVNTIEhlbGxvVVNCIFdvcmxkISEhJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc3QucGhhc2UgPSAnd2FpdERvbmUnOyBzdC53YWl0cyA9IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gZWxzZSBpZiAoYnVtcCgpKSBmYWlsKCdlY2hvMiB0aW1lb3V0Jyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjYXNlICd3YWl0RG9uZSc6XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmICh1YXJ0LmluY2x1ZGVzKCdVU0IgZG9uZScpKSB7IHNheSgnVVNCX0hPU1Q6UEFTUycpOyBzdC5waGFzZSA9ICdkb25lJzsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBlbHNlIGlmIChidW1wKCkpIGZhaWwoJ25vIFVTQiBkb25lJyk7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGRlZmF1bHQ6XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJyZWFrOyAvLyBkb25lIC8gZGVhZDogc2lsZW50XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoc3QucGhhc2UgPT09IGJlZm9yZVBoYXNlIHx8IHN0LnBoYXNlID09PSAnZGVhZCcgfHwganVzdE91dCkgYnJlYWs7XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICByZXBvcnQodWFydC5pbmNsdWRlcygnVVNCIGVudW0gZG9uZScpID8gJ2VudW1lcmF0ZWQnIDogKHN0LnBoYXNlID09PSAnaW5pdCcgfHwgc3QucGhhc2UgPT09ICd3YWl0UnN0JyA/ICdpbml0JyA6ICdyZXNldCcpKTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBVU0IgaG9zdCBuZXZlciBicmVha3MgdGhlIGRyYWluICovIH1cbiAgICAgICAgICAgICAgICAvLyBEaXNwbGF5LWNlbGwgZHJhaW5zIChEQ01JL1FTUEkvRlNNQy9TQUkpOiBob3N0LXNpZGUgcHJvb2ZcbiAgICAgICAgICAgICAgICAvLyBmb3IgdGhlIGNlbGwgYm91bmQgYXQgbG9hZC4gRWFjaCBmaXJlcyBvbmNlIHBlciBib290LlxuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IGNlbGwgPSBTdHJpbmcoKHNlbGYgYXMgYW55KS5mNENlbGwgfHwgJycpO1xuICAgICAgICAgICAgICAgICAgICAvLyBEaXNwbGF5IHNpbmsgZm9yIHRoZSBib3VuZCBjZWxsIChwZXItYm9vdCByZWYpLlxuICAgICAgICAgICAgICAgICAgICBjb25zdCBzaW5rOiBhbnkgPSAoY2VsbCA9PT0gJ2RjbWknIHx8IGNlbGwgPT09ICdxc3BpJyB8fCBjZWxsID09PSAnZnNtYycpXG4gICAgICAgICAgICAgICAgICAgICAgICA/IHNlbGYuZjRTaW5rKCdsdGRjJykgOiBudWxsO1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBzYXkgPSAobGluZTogc3RyaW5nKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHRhZyA9IGxpbmUgKyAnXFxuJztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRhZy5sZW5ndGg7IGkrKykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyAoc2VsZiBhcyBhbnkpLmVtaXRUeEJ5dGUodGFnLmNoYXJDb2RlQXQoaSksICdmNGNlbGwnKTsgfSBjYXRjaCB7IGJyZWFrOyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgIH07XG4gICAgICAgICAgICAgICAgICAgIC8vIERDTUk6IHRoZSBmZWQgc2Vuc29yIHBhdHRlcm4gKGtub3duIGF0IGJpbmQpIGFzXG4gICAgICAgICAgICAgICAgICAgIC8vIGdyYXlzY2FsZSBSR0IuIFRoZSBndWVzdCBwcm92ZXMgdGhlIGNhcHR1cmUgcGF0aFxuICAgICAgICAgICAgICAgICAgICAvLyAoc2Vuc29yIC0+IEZJRk8gLT4gRFIpIHZpYSBpdHMgc2VyaWFsIHN1bTsgdGhlIHNpbmtcbiAgICAgICAgICAgICAgICAgICAgLy8gcHJvdmVzIHRoZSBzYW1lIGJ5dGVzIHJlYWNoIGh1bWFuIGV5ZXMuXG4gICAgICAgICAgICAgICAgICAgIGlmIChzaW5rICYmIGNlbGwgPT09ICdkY21pJyAmJiAhKHNlbGYgYXMgYW55KS5mNERjbWkpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIChzZWxmIGFzIGFueSkuZjREY21pID0gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHBhdCA9IGY0RGNtaVBhdHRlcm4oKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHB4ID0gbmV3IEFycmF5KDE2KTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgMTY7IGkrKykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGcgPSBwYXRbaV0gJiAweGZmO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHB4W2ldID0gKChnIDw8IDE2KSB8IChnIDw8IDgpIHwgZykgPj4+IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyAoc2luayBhcyBhbnkpLm9uUmdiRnJhbWU/Lig0LCA0LCBweCk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgc2F5KCdEQ01JX1NSQzpQQVNTIDR4NCcpO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIC8vIFFTUEk6IHZlcmlmeSB0aGUgZnVsbCBib3VuZCBpbWFnZSB0aHJvdWdoIHRoZSBBSEIgbW1hcFxuICAgICAgICAgICAgICAgICAgICAvLyB3aW5kb3csIHRoZW4gc2hvdyBpdC4gVGhlIGd1ZXN0IHByb3ZlcyB0aGUgaW5kaXJlY3QgK1xuICAgICAgICAgICAgICAgICAgICAvLyBtbWFwIHBhdGhzIHZpYSBpdHMgc2VyaWFsIGNvbXBhcmU7IHRoZSBydW5uZXIgcHJvdmVzXG4gICAgICAgICAgICAgICAgICAgIC8vIGV2ZXJ5IHdvcmQgaW5kZXBlbmRlbnRseSBvZiBndWVzdCBzZXJpYWwuXG4gICAgICAgICAgICAgICAgICAgIGlmIChzaW5rICYmIGNlbGwgPT09ICdxc3BpJyAmJiAhKHNlbGYgYXMgYW55KS5mNFFzcGkpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGxldCBsaXZlID0gZmFsc2U7XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBsaXZlID0gISEoc2VsZi5tY3UgYXMgYW55KT8ucXNwaU1tYXBMaXZlPy4oKTsgfSBjYXRjaCB7IGxpdmUgPSBmYWxzZTsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGxpdmUpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBpbWcgPSBmNFFzcGlJbWFnZSgpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGxldCBvayA9IHRydWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgcHggPSBuZXcgQXJyYXkoMzIgKiAxNik7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChsZXQgdyA9IDA7IHcgPCAyNTY7IHcrKykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBsZXQgZ290ID0gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgZ290ID0gTnVtYmVyKChzZWxmLm1jdSBhcyBhbnkpLnFzcGlNbWFwUmVhZCh3ICogNCkpID4+PiAwOyB9IGNhdGNoIHsgb2sgPSBmYWxzZTsgYnJlYWs7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZXhwID0gKGltZ1t3ICogNF0gfCAoaW1nW3cgKiA0ICsgMV0gPDwgOCkgfCAoaW1nW3cgKiA0ICsgMl0gPDwgMTYpIHwgKGltZ1t3ICogNCArIDNdIDw8IDI0KSkgPj4+IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChnb3QgIT09IGV4cCkgeyBvayA9IGZhbHNlOyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBweFt3ICogMl0gPSBmNFJnYjU2NVRvUGFja2VkKGltZ1t3ICogNF0sIGltZ1t3ICogNCArIDFdKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgcHhbdyAqIDIgKyAxXSA9IGY0UmdiNTY1VG9QYWNrZWQoaW1nW3cgKiA0ICsgMl0sIGltZ1t3ICogNCArIDNdKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKG9rKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIChzZWxmIGFzIGFueSkuZjRRc3BpID0gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgKHNpbmsgYXMgYW55KS5vblJnYkZyYW1lPy4oMzIsIDE2LCBweCk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBzYXkoJ1FTUElfTU1BUDpQQVNTIDI1NicpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHNheSgnUVNQSV9NTUFQOkZBSUwnKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNFFzcGkgPSB0cnVlO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAvLyBGU01DOiB0aGUgODA4MCBoYW5kbGVyIGNvbGxlY3RlZCBwb3N0LVJBTVdSIHBpeGVscztcbiAgICAgICAgICAgICAgICAgICAgLy8gc2hvdyB0aGUgOHg4IGJ1cnN0IG9uY2UgNjQgd29yZHMgbGFuZC5cbiAgICAgICAgICAgICAgICAgICAgaWYgKHNpbmsgJiYgY2VsbCA9PT0gJ2ZzbWMnKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBmc3Q6IGFueSA9IChzZWxmIGFzIGFueSkuZjRGc21jO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGZzdCAmJiBmc3QucGl4ZWxzICYmIGZzdC5waXhlbHMubGVuZ3RoID49IDY0ICYmICFmc3QucHVzaGVkKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgZnN0LnB1c2hlZCA9IHRydWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgcHggPSBuZXcgQXJyYXkoNjQpO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGZvciAobGV0IGkgPSAwOyBpIDwgNjQ7IGkrKykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCB2ID0gTnVtYmVyKGZzdC5waXhlbHNbaV0pICYgMHhmZmZmO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBweFtpXSA9IGY0UmdiNTY1VG9QYWNrZWQodiAmIDB4ZmYsICh2ID4+IDgpICYgMHhmZik7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IChzaW5rIGFzIGFueSkub25SZ2JGcmFtZT8uKDgsIDgsIHB4KTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgc2F5KCdGU01DX1BYOjY0Jyk7XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgLy8gU0FJIGF1ZGlvLWJ1cyBsb29wYmFjayAobmFycm93IGNsYWltOiBndWVzdCBTQUlfQV9EUlxuICAgICAgICAgICAgICAgICAgICAvLyB3cml0ZXMgbGFuZCBpbiB0aGUgc2hhcmVkIGNhcHR1cmUgRklGTyDigJQgbm8gU0FJXG4gICAgICAgICAgICAgICAgICAgIC8vIGZyYW1lL3Nsb3QvY2xvY2sgYmVoYXZpb3IgZXhpc3RzIGluIHRoZSBtb2RlbCkuIFRoZVxuICAgICAgICAgICAgICAgICAgICAvLyBtb2RlbCBGSUZPIGRyYWlucyBpbnRvIHRoZSBzcGVha2VyIHJpbmcgcGVyIHN0ZXAsIHNvXG4gICAgICAgICAgICAgICAgICAgIC8vIGFjY3VtdWxhdGUgcmluZyBzYW1wbGVzIGFjcm9zcyBkcmFpbnMgKGdhdGluZyBvbiB0aGVcbiAgICAgICAgICAgICAgICAgICAgLy8gbW9kZWwgRklGTyBsZXZlbCByYWNlcyB0aGUgcGVyLXN0ZXAgZHJhaW4gYW5kIG5ldmVyXG4gICAgICAgICAgICAgICAgICAgIC8vIGZpcmVzKS4gVGhlIEZJRk8gY2Fubm90IGJlIGZha2VkIGJ5IGd1ZXN0IHNlcmlhbCwgc29cbiAgICAgICAgICAgICAgICAgICAgLy8gbWF0Y2hpbmcgc2FtcGxlcyBhcmUgaW5kZXBlbmRlbnQgcHJvb2YuXG4gICAgICAgICAgICAgICAgICAgIGlmICghKHNlbGYgYXMgYW55KS5mNFNhaURvbmUpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGFjYzogbnVtYmVyW10gPSAoKHNlbGYgYXMgYW55KS5mNFNhaUFjYyA9IChzZWxmIGFzIGFueSkuZjRTYWlBY2MgfHwgW10pO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGFjYy5sZW5ndGggPCAxNikge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIENhZGVuY2U6IHRha2VTcGVha2VyU2FtcGxlcyBpcyBhIHdhc23ihpJKUyBjb3B5XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gZXZlcnkgZHJhaW4sIGJ1dCB0aGUgY2FwdHVyZSBGSUZPIHBlcnNpc3RzIGluXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gdGhlIG1vZGVsIOKAlCBwb2xsaW5nIGV2ZXJ5IDR0aCBkcmFpbiAofjMybXMpXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gYWNjdW11bGF0ZXMgdGhlIHNhbWUgc2FtcGxlcyBpbiB0aGUgc2FtZSBvcmRlclxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIChndWVzdCB3cml0ZXMgMTYgcGVyIH4zczsgbm8gcmluZyBwcmVzc3VyZSkuXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3Qgc2FpVGljayA9IChOdW1iZXIoKHNlbGYgYXMgYW55KS5mNFNhaVRpY2spIHx8IDApICsgMTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLmY0U2FpVGljayA9IHNhaVRpY2s7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgaWYgKHNhaVRpY2sgJSA0ID09PSAxKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBzYW1wbGVzOiBBcnJheUxpa2U8bnVtYmVyPiA9IChzZWxmLm1jdSBhcyBhbnkpPy50YWtlU3BlYWtlclNhbXBsZXM/LigpIHx8IFtdO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBzYW1wbGVzLmxlbmd0aCAmJiBhY2MubGVuZ3RoIDwgMTY7IGkrKykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGFjYy5wdXNoKE1hdGgucm91bmQoTnVtYmVyKChzYW1wbGVzIGFzIGFueSlbaV0pICogMzI3NjgpKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGFjYy5sZW5ndGggPj0gMTYpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLmY0U2FpRG9uZSA9IHRydWU7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgbGV0IHN1bSA9IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCAxNjsgaSsrKSBzdW0gKz0gYWNjW2ldO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHNheSgnU0FJX0NBUDoxNjonICsgc3VtKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBkaXNwbGF5IGRyYWlucyBuZXZlciBicmVhayB0aGUgZHJhaW4gKi8gfVxuICAgICAgICAgICAgICAgIC8vIFN5c3RlbS1jZWxsIG1hcmtlcnMgKHN5cyBzcGVjcyk6IGFybSBob3N0LW9ic2VydmVkXG4gICAgICAgICAgICAgICAgLy8gZXZlbnQgY2FsbGJhY2tzIG9uY2UgKyBwb2xsIHBvd2VyLW1vZGUgb24gY2hhbmdlLlxuICAgICAgICAgICAgICAgIC8vIEFkZGl0aXZlOyBzaWxlbnQgd2hlbiB1bnVzZWQuXG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgbWN1UzogYW55ID0gc2VsZi5tY3UgYXMgYW55O1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBzYXkgPSAobGluZTogc3RyaW5nKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHRhZyA9IGxpbmUgKyAnXFxuJztcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRhZy5sZW5ndGg7IGkrKykge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBTb3VyY2UgJ3VhcnQwJywgTk9UIGEgcHJpdmF0ZSAnZjRzeXMnIHNvdXJjZTpcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gdGhlIHBhZ2UncyBzZXJpYWwgaW5ncmVzcyBhcmJpdHJhdGVzIE9ORVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBzb3VyY2UgcGVyIGJvYXJkIHBlciAyNDBtcyAodXNlU2VyaWFsSW5ncmVzc1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBkcm9wcyBhIGNodW5rIHdob3NlIHNvdXJjZSBkaWZmZXJzIGZyb20gdGhlXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIGxhc3QgYWNjZXB0ZWQgb25lIGluc2lkZSB0aGF0IHdpbmRvdykuIFdpdGggYVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBwcml2YXRlIHNvdXJjZSB0aGUgbWFya2VyIGZsaXBwZWQgdGhlXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIGFyYml0cmF0aW9uIHN0YXRlIGFuZCB0aGUgQk9BUkQnUyBPV04gb3V0cHV0XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC8vIHdhcyBzaWxlbnRseSBkcm9wcGVkIOKAlCB0aGUgUFdSIGNlbGwgbG9zdFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBldmVyeSBndWVzdCBsaW5lIHRvIHRoZSBGNFBXUl9NT0RFIG1hcmtlclxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBhbmQgdGhlIERlYnVnIGNlbGwgbG9zdCB0aGUgSVRNIGJ5dGVzLlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvLyBTYW1lIGZpeCBhcyB0aGUgRjRDTEsgZGl2aWRlciBtYXJrZXIgYWJvdmUuXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IChzZWxmIGFzIGFueSkuZW1pdFR4Qnl0ZSh0YWcuY2hhckNvZGVBdChpKSwgJ3VhcnQwJyk7IH0gY2F0Y2ggeyBicmVhazsgfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICB9O1xuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKG1jdVMgJiYgISgoc2VsZiBhcyBhbnkpLmY0U3lzV2lyZWQpKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5mNFN5c1dpcmVkID0gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBtY3VTLm9uRG1hVGMgPSAoYzogbnVtYmVyLCBzOiBudW1iZXIpID0+IHsgdHJ5IHsgc2F5KCdGNERNQV9UQzonICsgYyArICc6JyArIHMpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH0gfTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHsgbWN1Uy5vbldkb2dSZXNldCA9ICh3OiBudW1iZXIpID0+IHsgdHJ5IHsgc2F5KCdGNFdET0dfUlNUOicgKyB3KTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH07IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IG1jdVMub25SdGNBbGFybSA9IChhOiBudW1iZXIpID0+IHsgdHJ5IHsgc2F5KCdGNFJUQ19BTEFSTTonICsgYSk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB9OyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICB0cnkgeyBtY3VTLm9uRXh0aUVkZ2UgPSAobDogbnVtYmVyKSA9PiB7IHRyeSB7IHNheSgnRjRFWFRJX0VER0U6JyArIGwpOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH0gfTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gSVRNIHN0aW11bHVzIGJ5dGVzOiAndWFydDAnIGZvciB0aGUgc2FtZSBpbmdyZXNzXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gcmVhc29uIGFzIHRoZSBtYXJrZXJzIGFib3ZlIOKAlCBhIHByaXZhdGUgc291cmNlXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgLy8gbWFkZSB0aGUgcGFnZSBkcm9wIHRoZSBJVE0gc3RyZWFtLlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IG1jdVMub25JdG1CeXRlID0gKHA6IG51bWJlciwgYjogbnVtYmVyKSA9PiB7IHRyeSB7IChzZWxmIGFzIGFueSkuZW1pdFR4Qnl0ZShOdW1iZXIoYikgJiAweGZmLCAndWFydDAnKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH07IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogd2lyaW5nIG5ldmVyIGJyZWFrcyB0aGUgZHJhaW4gKi8gfVxuICAgICAgICAgICAgICAgICAgICAvLyBSYXJlLWV2ZW50IGNhZGVuY2UgKEYxIGYxUHdyVGljayBwYXJpdHkpOiBQV1JfQ1IgaXNcbiAgICAgICAgICAgICAgICAgICAgLy8gZmlybXdhcmUtc3RhdGljIGZvciB3aG9sZSBydW5zIOKAlCBvbmUgTU1JTyBGRkkgZXZlcnkgOHRoXG4gICAgICAgICAgICAgICAgICAgIC8vIGRyYWluICh+NjRtcyB3YWxsKSByZXBvcnRzIHRoZSBzYW1lIHRyYW5zaXRpb25zIHdpdGhcbiAgICAgICAgICAgICAgICAgICAgLy8gMS84dGggdGhlIGNyb3NzaW5ncy4gRmlyc3QgZHJhaW4gYWx3YXlzIHNhbXBsZXMgc28gdGhlXG4gICAgICAgICAgICAgICAgICAgIC8vIGluaXRpYWwgbW9kZSBtYXJrZXIgbmV2ZXIgd2FpdHMuIE1hcmtlciBzZXF1ZW5jZVxuICAgICAgICAgICAgICAgICAgICAvLyBvdGhlcndpc2UgdW5jaGFuZ2VkLlxuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZGMgPSAoTnVtYmVyKChzZWxmIGFzIGFueSkuZjREcmFpbkNvdW50KSB8fCAwKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmIChkYyA9PT0gMSB8fCBkYyAlIDggPT09IDApIHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBwbSA9IChtY3VTICYmIHR5cGVvZiBtY3VTLnB3ck1vZGUgPT09ICdmdW5jdGlvbicpID8gTnVtYmVyKG1jdVMucHdyTW9kZSgpKSA6IC0xO1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlmIChwbSA+PSAwICYmIHBtICE9PSBOdW1iZXIoKHNlbGYgYXMgYW55KS5mNFB3ckxhc3QgPz8gMCkpIHsgKHNlbGYgYXMgYW55KS5mNFB3ckxhc3QgPSBwbTsgc2F5KCdGNFBXUl9NT0RFOicgKyBwbSk7IH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGY0c3lzIG1hcmtlcnMgbmV2ZXIgYnJlYWsgdGhlIGRyYWluICovIH1cbiAgICAgICAgICAgICAgICBpZiAoIXR4UXVldWUubGVuZ3RoKSByZXR1cm4gW107XG4gICAgICAgICAgICAgICAgcmV0dXJuIHR4UXVldWUuc3BsaWNlKDAsIE1hdGgubWluKHR4UXVldWUubGVuZ3RoLCAxMDI0KSk7XG4gICAgICAgICAgICB9LFxuICAgICAgICAgICAgaW5qZWN0VWFydEJ5dGUodmFsdWU6IG51bWJlcikge1xuICAgICAgICAgICAgICAgIC8vIFJYIGdvZXMgdG8gdGhlIGJvYXJkJ3Mgb3duIFNlcmlhbCBwb3J0OiB1c2FydDIgb24gcGxhaW5cbiAgICAgICAgICAgICAgICAvLyBEaXNjbyBGNDA3LCB1c2FydDEgZXZlcnl3aGVyZSBlbHNlIChtaXJyb3JzIHVhcnRfYWRkcikuXG4gICAgICAgICAgICAgICAgY29uc3QgY2ggPSBTdHJpbmcuZnJvbUNoYXJDb2RlKHZhbHVlICYgMHhmZik7XG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgaWYgKGY0U2VyaWFsVXNhcnQoc2VsZi5jaGlwKSA9PT0gMikgc2VsZi5tY3U/LnVzYXJ0Mj8uc2VuZD8uKGNoKTtcbiAgICAgICAgICAgICAgICAgICAgZWxzZSBzZWxmLm1jdT8udXNhcnQxPy5zZW5kPy4oY2gpO1xuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIGdldFBjKCk6IG51bWJlciB7XG4gICAgICAgICAgICAgICAgdHJ5IHsgcmV0dXJuIE51bWJlcihzZWxmLm1jdT8uZ2V0UGM/LigpKSB8fCAwOyB9IGNhdGNoIHsgcmV0dXJuIDA7IH1cbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAvLyBJbnB1dCBpbmplY3Rpb24gZm9yIHRoZSBiYXNlIGJpZGlyZWN0aW9uYWwgcG9sbC4gUGFja2FnZSBBUEk6XG4gICAgICAgICAgICAvLyBncGlvLnBpbihiYW5rLCBuKS5zZXRJbnB1dChib29sKSAoaW5kZXguZC50cykuXG4gICAgICAgICAgICBzZXRHcGlvSW5wdXQocGluSWQ6IHN0cmluZywgaGlnaDogYm9vbGVhbik6IHZvaWQge1xuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHJhdyA9IFN0cmluZyhwaW5JZCB8fCAnJykudG9VcHBlckNhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgbSA9IHJhdy5tYXRjaCgvXlA/KFtBLUtdKShcXGR7MSwyfSkkLyk7XG4gICAgICAgICAgICAgICAgICAgIGlmICghbSkgcmV0dXJuO1xuICAgICAgICAgICAgICAgICAgICBzZWxmLm1jdT8uZ3Bpbz8ucGluPy4obVsxXSwgTnVtYmVyKG1bMl0pKT8uc2V0SW5wdXQ/LighIWhpZ2gpO1xuICAgICAgICAgICAgICAgICAgICAvLyBJRFIgaXMgd2hhdCBkaWdpdGFsUmVhZCgpIHNhbXBsZXMuIFRoZSBlbmdpbmUgb25seVxuICAgICAgICAgICAgICAgICAgICAvLyByZWZyZXNoZXMgaXQgb24gYW4gb2JzZXJ2ZWQgZWRnZSwgc28gYSBsZXZlbCBzdGF0aWMgZnJvbVxuICAgICAgICAgICAgICAgICAgICAvLyByZXNldCByZWFkcyAwIGZvcmV2ZXIuIE1pcnJvciBpdCBkaXJlY3RseSAoR1BJTyBiYXNlXG4gICAgICAgICAgICAgICAgICAgIC8vIDB4NDAwMjAwMDAsIElEUiArMHgxMCwgMHg0MDAgc3RyaWRlOyBGNCByZWdpc3RlciBtYXApLlxuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgZW11ID0gKHNlbGYubWN1IGFzIGFueSk/Ll9lbXU7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoZW11ICYmIHR5cGVvZiBlbXUucGVyaXBoUmVhZCA9PT0gJ2Z1bmN0aW9uJyAmJiB0eXBlb2YgZW11LnBlcmlwaFdyaXRlID09PSAnZnVuY3Rpb24nKSB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgaWRyQWRkciA9IDB4NDAwMjAwMTAgKyAobVsxXS5jaGFyQ29kZUF0KDApIC0gNjUpICogMHg0MDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgbiA9IE51bWJlcihtWzJdKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBjdXIgPSBlbXUucGVyaXBoUmVhZChpZHJBZGRyLCA0KSA+Pj4gMDtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBtYXNrID0gKDEgPDwgbikgPj4+IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgbmV4dCA9IGhpZ2ggPyAoKGN1ciB8IG1hc2spID4+PiAwKSA6ICgoY3VyICYgfm1hc2spID4+PiAwKTtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBpZiAobmV4dCAhPT0gY3VyKSBlbXUucGVyaXBoV3JpdGUoaWRyQWRkciwgNCwgbmV4dCk7XG4gICAgICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIHJlYWRBbmFsb2coX3JlZjogc3RyaW5nKTogbnVtYmVyIHtcbiAgICAgICAgICAgICAgICByZXR1cm4gTmFOOyAvLyBubyBBREMgcmVhZCBwYXRoIG9uIHRoZSBmYWNhZGUuXG4gICAgICAgICAgICB9LFxuICAgICAgICAgICAgY2xvc2UoKTogdm9pZCB7XG4gICAgICAgICAgICAgICAgdHJ5IHsgZ3Bpb1Vuc3Vicy5mb3JFYWNoKCh1KSA9PiB7IHRyeSB7IHUoKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH0pOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICB0cnkgeyBzZWxmLnN0b3BGNE5ldExpbmsoKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgdHJ5IHsgc2VsZi5tY3U/LmNsb3NlPy4oKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgc2VsZi5tY3UgPSBudWxsO1xuICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIHJlc2V0RW5naW5lKCk6IHZvaWQge1xuICAgICAgICAgICAgICAgIHRyeSB7IHNlbGYubWN1Py5yZXNldD8uKCk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgfSxcbiAgICAgICAgfTtcbiAgICB9XG5cbiAgICAvKiogU3RhcnQgdGhlIHVuaWZpZWQtZ2F0ZXdheSBFdGhlcm5ldCBsaW5rIChwb3N0LWNyZWF0ZSwgcHJlLXN0ZXApLlxuICAgICAqIFJlcXVpcmVzIHRoZSBmYWNhZGUgZXRoSW5qZWN0ICsgYW4gRVRILWNhcGFibGUgY2hpcC4gTGluayB1cCBpc1xuICAgICAqIGRyaXZlbiBzbyBCTVNSL1BIWVNUUyByZXBvcnQgY2FycmllciAoc2lsaWNvbjogZXh0ZXJuYWwgUEhZKS4gKi9cbiAgICBwcml2YXRlIHN0YXJ0RjROZXRMaW5rKCk6IHZvaWQge1xuICAgICAgICBpZiAodGhpcy5uZXRMaW5rIHx8ICF0aGlzLm1jdSkgcmV0dXJuO1xuICAgICAgICB0cnkge1xuICAgICAgICAgICAgaWYgKCF0aGlzLmY0RXRoQ2FwYWJsZSkgcmV0dXJuO1xuICAgICAgICAgICAgaWYgKHR5cGVvZiAodGhpcy5tY3UgYXMgYW55KT8uZXRoSW5qZWN0ICE9PSAnZnVuY3Rpb24nKSByZXR1cm47XG4gICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgIGlmICh0eXBlb2YgKHRoaXMubWN1IGFzIGFueSk/LmV0aFNldExpbmsgPT09ICdmdW5jdGlvbicpICh0aGlzLm1jdSBhcyBhbnkpLmV0aFNldExpbmsodHJ1ZSk7XG4gICAgICAgICAgICB9IGNhdGNoIHsgLyogbGluayBuZXZlciBicmVha3MgYm9vdCAqLyB9XG4gICAgICAgICAgICBjb25zdCByb29tID0gdGhpcy5uZXRTZXNzaW9uSWQgfHwgU3RyaW5nKHRoaXMuYm9hcmRJZCB8fCAnZjQnKTtcbiAgICAgICAgICAgIGNvbnN0IGJhdHRyczogYW55ID0gdGhpcy5jb21wQXR0ckJ5SWQ/LmdldD8uKHRoaXMuYm9hcmRJZCkgfHwge307XG4gICAgICAgICAgICBjb25zdCBpc1ByaXZhdGUgPSBTdHJpbmcoYmF0dHJzPy5wcml2YXRlR2F0ZXdheSB8fCAnJykgPT09ICd0cnVlJztcbiAgICAgICAgICAgIGNvbnN0IGd3VXJsID0gcmVzb2x2ZUdhdGV3YXlVcmwoYmF0dHJzPy5nYXRld2F5VXJsLCBpc1ByaXZhdGUsIHRoaXMubmV0R2F0ZXdheVVybCB8fCBHQVRFV0FZX0RFRkFVTFRfVVJMKTtcbiAgICAgICAgICAgIGNvbnN0IGxpbmsgPSBuZXcgR2F0ZXdheUxpbmsoZ3dVcmwsIHJvb20sIHtcbiAgICAgICAgICAgICAgICBvbkZyYW1lOiAoZnJhbWU6IFVpbnQ4QXJyYXkpID0+IHtcbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGNweSA9IGZyYW1lLnNsaWNlKCk7XG4gICAgICAgICAgICAgICAgICAgICAgICB0aGlzLm5ldFJ4LnB1c2goY3B5KTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGlmICh0aGlzLm5ldFJ4Lmxlbmd0aCA+IDI1NikgdGhpcy5uZXRSeC5zaGlmdCgpO1xuICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogaW5ncmVzcyBuZXZlciBicmVha3MgdGhlIHNpbSAqLyB9XG4gICAgICAgICAgICAgICAgfSxcbiAgICAgICAgICAgICAgICBvblN0YXR1czogKHMpID0+IHtcbiAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgIHRoaXMubmV0VXAgPSAhIXMudXA7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAocy5pcCkgdGhpcy5uZXRJcCA9IHMuaXA7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCB0eEJ5dGVzID0gcy50eEJ5dGVzIHx8IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCByeEJ5dGVzID0gcy5yeEJ5dGVzIHx8IDA7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBrZXkgPSBgJHt0aGlzLm5ldFVwID8gJzEnIDogJzAnfXwke3RoaXMubmV0SXB9fCR7dHhCeXRlc318JHtyeEJ5dGVzfWA7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAoa2V5ID09PSB0aGlzLm5ldExhc3RQdWJsaXNoZWQpIHJldHVybjtcbiAgICAgICAgICAgICAgICAgICAgICAgIHRoaXMubmV0TGFzdFB1Ymxpc2hlZCA9IGtleTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IGluc3QgPSB0aGlzLmluc3RhbmNlcy5nZXQodGhpcy5ib2FyZElkKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7IChpbnN0IGFzIGFueSk/LnNldFN0YXRlPy4oeyBuZXRVcDogdGhpcy5uZXRVcCwgbmV0SXA6IHRoaXMubmV0SXAsIHR4Qnl0ZXMsIHJ4Qnl0ZXMgfSk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAoc2VsZiBhcyBhbnkpLnBvc3RNZXNzYWdlPy4oe1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0eXBlOiAnTkVUX1NUQVRVUycsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGJvYXJkSWQ6IHRoaXMuYm9hcmRJZCxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc3RhdHVzOiB7XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB1cDogdGhpcy5uZXRVcCxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGlwOiB0aGlzLm5ldElwLFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgcm9vbTogcy5yb29tIHx8ICcnLFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgdHhCeXRlcyxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHJ4Qnl0ZXMsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB0eFBhY2tldHM6IHMudHhQYWNrZXRzIHx8IDAsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICByeFBhY2tldHM6IHMucnhQYWNrZXRzIHx8IDAsXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgfSBjYXRjaCB7IC8qIHN0YXR1cyBuZXZlciBicmVha3MgdGhlIHNpbSAqLyB9XG4gICAgICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgdGhpcy5uZXRMaW5rID0gbGluaztcbiAgICAgICAgICAgIGxpbmsub3BlbigpO1xuICAgICAgICB9IGNhdGNoIHsgLyogbGluayBuZXZlciBicmVha3MgYm9vdCAqLyB9XG4gICAgfVxuXG4gICAgcHJpdmF0ZSBwdWJsaXNoTmV0U3RhdHVzKCk6IHZvaWQge1xuICAgICAgICB0cnkge1xuICAgICAgICAgICAgY29uc3Qgc3QgPSB0aGlzLm5ldExpbms/LmdldFN0YXRzKCk7XG4gICAgICAgICAgICBjb25zdCB0eEJ5dGVzID0gc3Q/LnR4Qnl0ZXMgfHwgMDtcbiAgICAgICAgICAgIGNvbnN0IHJ4Qnl0ZXMgPSBzdD8ucnhCeXRlcyB8fCAwO1xuICAgICAgICAgICAgY29uc3Qga2V5ID0gYCR7dGhpcy5uZXRVcCA/ICcxJyA6ICcwJ318JHt0aGlzLm5ldElwfXwke3R4Qnl0ZXN9fCR7cnhCeXRlc31gO1xuICAgICAgICAgICAgaWYgKGtleSA9PT0gdGhpcy5uZXRMYXN0UHVibGlzaGVkKSByZXR1cm47XG4gICAgICAgICAgICB0aGlzLm5ldExhc3RQdWJsaXNoZWQgPSBrZXk7XG4gICAgICAgICAgICBjb25zdCBpbnN0ID0gdGhpcy5pbnN0YW5jZXMuZ2V0KHRoaXMuYm9hcmRJZCk7XG4gICAgICAgICAgICB0cnkgeyAoaW5zdCBhcyBhbnkpPy5zZXRTdGF0ZT8uKHsgbmV0VXA6IHRoaXMubmV0VXAsIG5ldElwOiB0aGlzLm5ldElwLCB0eEJ5dGVzLCByeEJ5dGVzIH0pOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgKHNlbGYgYXMgYW55KS5wb3N0TWVzc2FnZT8uKHtcbiAgICAgICAgICAgICAgICAgICAgdHlwZTogJ05FVF9TVEFUVVMnLFxuICAgICAgICAgICAgICAgICAgICBib2FyZElkOiB0aGlzLmJvYXJkSWQsXG4gICAgICAgICAgICAgICAgICAgIHN0YXR1czoge1xuICAgICAgICAgICAgICAgICAgICAgICAgdXA6IHRoaXMubmV0VXAsXG4gICAgICAgICAgICAgICAgICAgICAgICBpcDogdGhpcy5uZXRJcCxcbiAgICAgICAgICAgICAgICAgICAgICAgIHJvb206IHN0Py5yb29tIHx8ICcnLFxuICAgICAgICAgICAgICAgICAgICAgICAgdHhCeXRlcyxcbiAgICAgICAgICAgICAgICAgICAgICAgIHJ4Qnl0ZXMsXG4gICAgICAgICAgICAgICAgICAgICAgICB0eFBhY2tldHM6IHN0Py50eFBhY2tldHMgfHwgMCxcbiAgICAgICAgICAgICAgICAgICAgICAgIHJ4UGFja2V0czogc3Q/LnJ4UGFja2V0cyB8fCAwLFxuICAgICAgICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiBzdGF0dXMgbmV2ZXIgYnJlYWtzIHRoZSBzaW0gKi8gfVxuICAgIH1cblxuICAgIGV4cG9ydFBjYXAoKTogVWludDhBcnJheSB8IG51bGwge1xuICAgICAgICByZXR1cm4gdGhpcy5uZXRMaW5rID8gdGhpcy5uZXRMaW5rLmV4cG9ydFBjYXAoKSA6IG51bGw7XG4gICAgfVxuXG4gICAgLyoqIFBlci1kcmFpbiBwdW1wOiBUWCBxdWV1ZSDihpIgZ2F0ZXdheSwgcXVldWVkIFJYIOKGkiBldGhJbmplY3QgKOKJpDgpLiAqL1xuICAgIHByaXZhdGUgcHVtcEY0TmV0TGluaygpOiB2b2lkIHtcbiAgICAgICAgY29uc3QgbGluayA9IHRoaXMubmV0TGluaztcbiAgICAgICAgY29uc3QgbWN1ID0gdGhpcy5tY3UgYXMgYW55O1xuICAgICAgICBpZiAoIWxpbmsgfHwgIW1jdSkgcmV0dXJuO1xuICAgICAgICB0cnkge1xuICAgICAgICAgICAgaWYgKGxpbmsuaXNPcGVuICYmIHRoaXMubmV0VHgubGVuZ3RoID4gMCkge1xuICAgICAgICAgICAgICAgIGNvbnN0IGJhdGNoID0gdGhpcy5uZXRUeC5zcGxpY2UoMCwgdGhpcy5uZXRUeC5sZW5ndGgpO1xuICAgICAgICAgICAgICAgIGZvciAoY29uc3QgZiBvZiBiYXRjaCkgeyB0cnkgeyBsaW5rLnNlbmQoZik7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfSB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBpZiAodGhpcy5uZXRSeC5sZW5ndGggPiAwICYmIHR5cGVvZiBtY3U/LmV0aEluamVjdCA9PT0gJ2Z1bmN0aW9uJykge1xuICAgICAgICAgICAgICAgIGNvbnN0IGJhdGNoID0gdGhpcy5uZXRSeC5zcGxpY2UoMCwgTWF0aC5taW4oOCwgdGhpcy5uZXRSeC5sZW5ndGgpKTtcbiAgICAgICAgICAgICAgICBmb3IgKGNvbnN0IGYgb2YgYmF0Y2gpIHsgdHJ5IHsgbWN1LmV0aEluamVjdChmKTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9IH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIHRoaXMucHVibGlzaE5ldFN0YXR1cygpO1xuICAgICAgICB9IGNhdGNoIHsgLyogcHVtcCBuZXZlciBicmVha3MgdGhlIGRyYWluICovIH1cbiAgICB9XG5cbiAgICAvKiogVGVhciBkb3duIHRoZSBFdGhlcm5ldCBsaW5rIChjbG9zZSkuICovXG4gICAgcHJpdmF0ZSBzdG9wRjROZXRMaW5rKCk6IHZvaWQge1xuICAgICAgICB0cnkgeyB0aGlzLm5ldExpbms/LmNsb3NlKCk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICB0aGlzLm5ldExpbmsgPSBudWxsO1xuICAgICAgICB0aGlzLm5ldFR4ID0gW107XG4gICAgICAgIHRoaXMubmV0UnggPSBbXTtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGlmICh0eXBlb2YgKHRoaXMubWN1IGFzIGFueSk/LmV0aFNldExpbmsgPT09ICdmdW5jdGlvbicpICh0aGlzLm1jdSBhcyBhbnkpLmV0aFNldExpbmsoZmFsc2UpO1xuICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICB9XG5cbiAgICBwcml2YXRlIGhvb2tHcGlvKHVuc3ViczogQXJyYXk8KCkgPT4gdm9pZD4pOiB2b2lkIHtcbiAgICAgICAgaWYgKCF0aGlzLm1jdT8uZ3BpbykgcmV0dXJuO1xuICAgICAgICAvLyBGNDA3IGV4cG9zZXMgYmFua3MgQeKAk0s7IEY0MDEvRjQxMSBB4oCTRjsgRjQyOSBB4oCTSy4gV2F0Y2ggdGhlXG4gICAgICAgIC8vIGhlYWRlci1yZWxldmFudCBzdWJzZXQ7IHBlci1jaGlwIExFRCAoQk9BUkRfTEVEIG1hcCkgZHJpdmVzIHN0YXRlLlxuICAgICAgICBjb25zdCBiYW5rcyA9IFsnQScsICdCJywgJ0MnLCAnRCcsICdFJ107XG4gICAgICAgIGNvbnN0IGxlZCA9IGY0TGVkRm9yKHRoaXMuY2hpcCk7XG4gICAgICAgIGZvciAoY29uc3QgYmFuayBvZiBiYW5rcykge1xuICAgICAgICAgICAgZm9yIChsZXQgcGluID0gMDsgcGluIDwgMTY7IHBpbisrKSB7XG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgaCA9IHRoaXMubWN1LmdwaW8ucGluKGJhbmssIHBpbik7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHUgPSBoLm9uKCdjaGFuZ2UnLCAoaGlnaDogYm9vbGVhbikgPT4ge1xuICAgICAgICAgICAgICAgICAgICAgICAgdGhpcy5wdWJsaXNoR3BpbyhgUCR7YmFua30ke3Bpbn1gLCAhIWhpZ2gpO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKGJhbmsgPT09IGxlZC5iYW5rICYmIHBpbiA9PT0gbGVkLnBpbikge1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHRyeSB7ICh0aGlzLmluc3RhbmNlcy5nZXQodGhpcy5ib2FyZElkKSBhcyBhbnkpPy5zZXRTdGF0ZT8uKHsgYnVpbHRJbkxlZDogISFoaWdoIH0pOyB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICAgICAgICAgIGlmICh0eXBlb2YgdSA9PT0gJ2Z1bmN0aW9uJykgdW5zdWJzLnB1c2godSk7XG4gICAgICAgICAgICAgICAgICAgIC8vIFNlZWQgdGhlIGluaXRpYWwgbGV2ZWw6IGhvb2tzIGFyZSBjaGFuZ2Utb25seSwgc28gYVxuICAgICAgICAgICAgICAgICAgICAvLyBwaW4gcmVzdGluZyBhdCBpdHMgcmVzZXQgbGV2ZWwgKGUuZy4gUEIxMyBkcml2ZW4gTE9XXG4gICAgICAgICAgICAgICAgICAgIC8vID09IHJlc2V0IExPVykgbmV2ZXIgcHVibGlzaGVzIOKAlCBwaW5TdGF0ZXMgc3RheXNcbiAgICAgICAgICAgICAgICAgICAgLy8gZW1wdHkgYW5kIHRoZSBEQyBzb2x2ZXIgdHJlYXRzIHRoZSBuZXQgYXMgZmxvYXRpbmdcbiAgICAgICAgICAgICAgICAgICAgLy8gKEtTMkUgQ09JTDIgc29sdmVkIHRvIDUuMFYgdGhyb3VnaCB0aGUgY29pbCBpbnN0ZWFkXG4gICAgICAgICAgICAgICAgICAgIC8vIG9mIHRoZSBkcml2ZW4gMFYsIHJlbGF5IG5ldmVyIGVuZXJnaXplZCkuXG4gICAgICAgICAgICAgICAgICAgIHRyeSB7IHRoaXMucHVibGlzaEdwaW8oYFAke2Jhbmt9JHtwaW59YCwgISFoLnJlYWQoKSk7IH0gY2F0Y2ggeyAvKiBpZ25vcmUgKi8gfVxuICAgICAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBza2lwIG1pc3NpbmcgcGluICovIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgICAvLyBGNDI5IFBHMTMgbGl2ZXMgb3V0c2lkZSB0aGUgQeKAk0Ugc3Vic2V0IOKAlCB3YXRjaCBpdCBleHBsaWNpdGx5LlxuICAgICAgICBpZiAobGVkLmJhbmsgPT09ICdHJykge1xuICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICBjb25zdCBoID0gdGhpcy5tY3UuZ3Bpby5waW4oJ0cnLCAxMyk7XG4gICAgICAgICAgICAgICAgY29uc3QgdSA9IGgub24oJ2NoYW5nZScsIChoaWdoOiBib29sZWFuKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgIHRoaXMucHVibGlzaEdwaW8oJ1BHMTMnLCAhIWhpZ2gpO1xuICAgICAgICAgICAgICAgICAgICB0cnkgeyAodGhpcy5pbnN0YW5jZXMuZ2V0KHRoaXMuYm9hcmRJZCkgYXMgYW55KT8uc2V0U3RhdGU/Lih7IGJ1aWx0SW5MZWQ6ICEhaGlnaCB9KTsgfSBjYXRjaCB7IC8qIGlnbm9yZSAqLyB9XG4gICAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICAgICAgaWYgKHR5cGVvZiB1ID09PSAnZnVuY3Rpb24nKSB1bnN1YnMucHVzaCh1KTtcbiAgICAgICAgICAgIH0gY2F0Y2ggeyAvKiBza2lwIG1pc3NpbmcgcGluICovIH1cbiAgICAgICAgfVxuICAgIH1cblxuICAgIC8vIFBXTSBlZGdlIG1lYXN1cmVtZW50IGZvciBQV01Qcm90b2NvbC1jbGFzcyBjb25zdW1lcnMgKHNlcnZvLCBidXp6ZXIsXG4gICAgLy8gc3BlYWtlciwgdGI2NjEyKTogdGhlIGJhc2UgZGlzcGF0Y2hPcHRpb25hbFByb3RvY29scyBmdW5uZWwgY2FsbHNcbiAgICAvLyBvblBXTShwaW4sIHtib2FyZFBpbiwgaXNIaWdofSkgd2l0aCBOTyBmcmVxL2R1dHkvcHVsc2VVcywgd2hpY2hcbiAgICAvLyBQV01Qcm90b2NvbCBjYW4gbmV2ZXIgc2V0dGxlIG9uIChwcm92ZW4gbGl2ZTogc2Vydm8vYnV6emVyL3NwZWFrZXJcbiAgICAvLyBwaW5Ub2dnbGVzIGFkdmFuY2Ugd2hpbGUgcHdtRnJlcXVlbmN5SHovcHVsc2VVcyBzdGF5IDApLiBNZWFzdXJlXG4gICAgLy8gcmVhbCBlZGdlcyBoZXJlIGluc3RlYWQ6IGhvb2sgc3RhbXBzIGFyZSBzaW1DeWNsZUNvdW50LWRvbWFpbiwgYW5kXG4gICAgLy8gc2xpY2UgcXVhbnRpemF0aW9uIGlzIGFic29yYmVkIGJ5IGF2ZXJhZ2luZyB0aGUgbGFzdCA4IHBlcmlvZHNcbiAgICAvLyBiZWZvcmUgZmVlZGluZyBzZXR0bGVkIG1ldGEgKHRoZSBwcm90b2NvbCdzIG93biA0LXNhbXBsZSBzdGFiaWxpdHlcbiAgICAvLyB3aW5kb3cgdGhlbiBzZWVzIDw1JSBqaXR0ZXIgb24gYSBzdGVhZHkgc2lnbmFsKS4gVGltZXItQUYgb3V0cHV0c1xuICAgIC8vIChhbmFsb2dXcml0ZSkgcHJvZHVjZSBubyBHUElPIGNoYW5nZSBob29rcyBhdCBhbGwg4oCUIHRob3NlIHBpbnMgYXJlXG4gICAgLy8gc2VydmVkIGJ5IHRoZSBUSU0zIHRhcCBleHRlbnNpb24gKGY0RmVlZFRhcFB3bSkgd2hlbiB0aGV5IGxhbmQgb25cbiAgICAvLyBUSU0zX0NIMSAoUEE2KSwgdGhlIG9uZSB0aW1lciB0aGUgZW5naW5lIHRhcCByZXBvcnRzLlxuICAgIHByaXZhdGUgZjRQd21FZGdlcyA9IG5ldyBNYXA8c3RyaW5nLCB7IGxldmVsOiBib29sZWFuOyBsYXN0UmlzZTogbnVtYmVyOyBsYXN0RmFsbDogbnVtYmVyOyBwdWxzZXM6IG51bWJlcltdOyBwZXJpb2RzOiBudW1iZXJbXSB9PigpO1xuXG4gICAgcHJvdGVjdGVkIG92ZXJyaWRlIHB1Ymxpc2hHcGlvKHBpbklkOiBzdHJpbmcsIGlzSGlnaDogYm9vbGVhbiwgYW5hbG9nVj86IG51bWJlciwgc3RhbXBPdmVycmlkZT86IG51bWJlcik6IHZvaWQge1xuICAgICAgICB0cnkgeyB0aGlzLmY0TWVhc3VyZVB3bUVkZ2UocGluSWQsICEhaXNIaWdoLCBOdW1iZXIuaXNGaW5pdGUoc3RhbXBPdmVycmlkZSBhcyBudW1iZXIpID8gTWF0aC5mbG9vcihzdGFtcE92ZXJyaWRlIGFzIG51bWJlcikgOiBNYXRoLmZsb29yKE51bWJlcigodGhpcyBhcyBhbnkpLnNpbUN5Y2xlQ291bnQpIHx8IDApKTsgfSBjYXRjaCB7IC8qIG1lYXN1cmVtZW50IG5ldmVyIGJyZWFrcyBwdWJsaXNoaW5nICovIH1cbiAgICAgICAgc3VwZXIucHVibGlzaEdwaW8ocGluSWQsIGlzSGlnaCwgYW5hbG9nViwgc3RhbXBPdmVycmlkZSk7XG4gICAgfVxuXG4gICAgcHJpdmF0ZSBmNE1lYXN1cmVQd21FZGdlKHBpbklkOiBzdHJpbmcsIGlzSGlnaDogYm9vbGVhbiwgc3RhbXA6IG51bWJlcik6IHZvaWQge1xuICAgICAgICBpZiAoIU51bWJlci5pc0Zpbml0ZShzdGFtcCkpIHJldHVybjtcbiAgICAgICAgbGV0IGUgPSB0aGlzLmY0UHdtRWRnZXMuZ2V0KHBpbklkKTtcbiAgICAgICAgaWYgKCFlKSB7IGUgPSB7IGxldmVsOiBpc0hpZ2gsIGxhc3RSaXNlOiAtMSwgbGFzdEZhbGw6IC0xLCBwdWxzZXM6IFtdLCBwZXJpb2RzOiBbXSB9OyB0aGlzLmY0UHdtRWRnZXMuc2V0KHBpbklkLCBlKTsgcmV0dXJuOyB9XG4gICAgICAgIGlmIChlLmxldmVsID09PSBpc0hpZ2gpIHJldHVybjsgLy8gc2FtZS1sZXZlbCByZS1kZWxpdmVyeSAocHVibGlzaEdwaW8gZGVkdXBzIGlkZW50aWNhbGx5KVxuICAgICAgICBlLmxldmVsID0gaXNIaWdoO1xuICAgICAgICBpZiAoaXNIaWdoKSB7XG4gICAgICAgICAgICBpZiAoZS5sYXN0UmlzZSA+PSAwKSB7XG4gICAgICAgICAgICAgICAgY29uc3QgcGVyaW9kID0gc3RhbXAgLSBlLmxhc3RSaXNlO1xuICAgICAgICAgICAgICAgIGlmIChwZXJpb2QgPiAwKSB7IGUucGVyaW9kcy5wdXNoKHBlcmlvZCk7IGlmIChlLnBlcmlvZHMubGVuZ3RoID4gOCkgZS5wZXJpb2RzLnNoaWZ0KCk7IH1cbiAgICAgICAgICAgICAgICBpZiAoZS5sYXN0RmFsbCA+IGUubGFzdFJpc2UpIHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgcHVsc2UgPSBlLmxhc3RGYWxsIC0gZS5sYXN0UmlzZTtcbiAgICAgICAgICAgICAgICAgICAgaWYgKHB1bHNlID4gMCkgeyBlLnB1bHNlcy5wdXNoKHB1bHNlKTsgaWYgKGUucHVsc2VzLmxlbmd0aCA+IDgpIGUucHVsc2VzLnNoaWZ0KCk7IH1cbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBlLmxhc3RSaXNlID0gc3RhbXA7XG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICBpZiAoZS5sYXN0UmlzZSA+PSAwICYmIHN0YW1wID4gZS5sYXN0UmlzZSkge1xuICAgICAgICAgICAgICAgIGUucHVsc2VzLnB1c2goc3RhbXAgLSBlLmxhc3RSaXNlKTtcbiAgICAgICAgICAgICAgICBpZiAoZS5wdWxzZXMubGVuZ3RoID4gOCkgZS5wdWxzZXMuc2hpZnQoKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGUubGFzdEZhbGwgPSBzdGFtcDtcbiAgICAgICAgfVxuICAgICAgICBpZiAoZS5wdWxzZXMubGVuZ3RoIDwgMiB8fCBlLnBlcmlvZHMubGVuZ3RoIDwgMikgcmV0dXJuO1xuICAgICAgICBjb25zdCBwZXJVcyA9IE1hdGgubWF4KDEsIE51bWJlcih0aGlzLmN5Y2xlc1Blck1pY3Jvc2Vjb25kKCkpIHx8IDE2OCk7XG4gICAgICAgIGNvbnN0IGF2ZyA9ICh4czogbnVtYmVyW10pID0+IHhzLnJlZHVjZSgoYSwgYikgPT4gYSArIGIsIDApIC8geHMubGVuZ3RoO1xuICAgICAgICBjb25zdCBwZXJpb2RVcyA9IGF2ZyhlLnBlcmlvZHMpIC8gcGVyVXM7XG4gICAgICAgIGNvbnN0IHB1bHNlVXMgPSBhdmcoZS5wdWxzZXMpIC8gcGVyVXM7XG4gICAgICAgIGlmICghKHBlcmlvZFVzID4gMSkgfHwgIShwdWxzZVVzID49IDEpIHx8IHB1bHNlVXMgPj0gcGVyaW9kVXMpIHJldHVybjtcbiAgICAgICAgY29uc3QgZnJlcXVlbmN5SHogPSAxZTYgLyBwZXJpb2RVcztcbiAgICAgICAgaWYgKCEoZnJlcXVlbmN5SHogPiAwKSB8fCBmcmVxdWVuY3lIeiA+IDFlNikgcmV0dXJuO1xuICAgICAgICBjb25zdCBkdXR5Q3ljbGUgPSBwdWxzZVVzIC8gcGVyaW9kVXM7XG4gICAgICAgIGZvciAoY29uc3QgZXAgb2YgdGhpcy5nZXRQcm90b2NvbEVuZHBvaW50c0ZvclBpbihwaW5JZCkpIHtcbiAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgY29uc3QgaW5zdDogYW55ID0gZXAuaW5zdCBhcyBhbnk7XG4gICAgICAgICAgICAgICAgaWYgKHR5cGVvZiBpbnN0Py5vblBXTSAhPT0gJ2Z1bmN0aW9uJyB8fCB0eXBlb2YgaW5zdD8uZ2V0UFdNUGluTmFtZXMgIT09ICdmdW5jdGlvbicpIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgIGNvbnN0IG5hbWVzID0gKGluc3QuZ2V0UFdNUGluTmFtZXMoKSBhcyBhbnlbXSkubWFwKChuKSA9PiBTdHJpbmcobikudG9VcHBlckNhc2UoKSk7XG4gICAgICAgICAgICAgICAgaWYgKCFuYW1lcy5pbmNsdWRlcyhTdHJpbmcoZXAucGluSWQpLnRvVXBwZXJDYXNlKCkpKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICBpbnN0Lm9uUFdNKGVwLnBpbklkLCB7IGZyZXF1ZW5jeUh6LCBkdXR5Q3ljbGUsIHB1bHNlVXMsIHBlcmlvZFVzLCB3aWR0aEV4YWN0OiB0cnVlLCBjeWNsZXM6IHN0YW1wIH0pO1xuICAgICAgICAgICAgfSBjYXRjaCB7IC8qIG9uZSBpbnN0YW5jZSBuZXZlciBicmVha3MgcHdtIG1lYXN1cmVtZW50ICovIH1cbiAgICAgICAgfVxuICAgIH1cblxuICAgIC8qKiBUSU0zLXRhcCBleHRlbnNpb246IGZlZWQgUFdNUHJvdG9jb2wtY2xhc3MgZW5kcG9pbnRzIHdpcmVkIHRvIGFcbiAgICAgKiAgVElNM19DSDEgYm9hcmQgcGluIChQQTYpIGZyb20gdGhlIGVuZ2luZSBidXp6ZXIgdGFwJ3MgZnJlcS9kdXR5XG4gICAgICogIChwdWxzZVVzIGRlcml2ZWQgZHV0ecOXcGVyaW9kIOKAlCB0aGUgdGFwIHJlcG9ydHMgdGhlIG1vZGVsZWQgdGltZXJcbiAgICAgKiAgcmVncywgc28gdGhpcyBpcyBtZWFzdXJlZCwgbm90IHN5bnRoZXNpemVkKS4gKi9cbiAgICBwcml2YXRlIGY0RmVlZFRhcFB3bShkdXR5OiBudW1iZXIsIGZyZXFUcnVlOiBudW1iZXIpOiB2b2lkIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgIGlmICghKGR1dHkgPiAwKSB8fCAhKGZyZXFUcnVlID4gMCkpIHJldHVybjtcbiAgICAgICAgICAgIGNvbnN0IHBlcmlvZFVzID0gMWU2IC8gZnJlcVRydWU7XG4gICAgICAgICAgICBjb25zdCBwdWxzZVVzID0gZHV0eSAqIHBlcmlvZFVzO1xuICAgICAgICAgICAgaWYgKCEocHVsc2VVcyA+PSAxKSkgcmV0dXJuO1xuICAgICAgICAgICAgZm9yIChjb25zdCBwaW5JZCBvZiBbJ1BBNiddKSB7XG4gICAgICAgICAgICAgICAgZm9yIChjb25zdCBlcCBvZiB0aGlzLmdldFByb3RvY29sRW5kcG9pbnRzRm9yUGluKHBpbklkKSkge1xuICAgICAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgaW5zdDogYW55ID0gZXAuaW5zdCBhcyBhbnk7XG4gICAgICAgICAgICAgICAgICAgICAgICBpZiAodHlwZW9mIGluc3Q/Lm9uUFdNICE9PSAnZnVuY3Rpb24nIHx8IHR5cGVvZiBpbnN0Py5nZXRQV01QaW5OYW1lcyAhPT0gJ2Z1bmN0aW9uJykgY29udGludWU7XG4gICAgICAgICAgICAgICAgICAgICAgICBjb25zdCBuYW1lcyA9IChpbnN0LmdldFBXTVBpbk5hbWVzKCkgYXMgYW55W10pLm1hcCgobikgPT4gU3RyaW5nKG4pLnRvVXBwZXJDYXNlKCkpO1xuICAgICAgICAgICAgICAgICAgICAgICAgaWYgKCFuYW1lcy5pbmNsdWRlcyhTdHJpbmcoZXAucGluSWQpLnRvVXBwZXJDYXNlKCkpKSBjb250aW51ZTtcbiAgICAgICAgICAgICAgICAgICAgICAgIGluc3Qub25QV00oZXAucGluSWQsIHsgZnJlcXVlbmN5SHo6IGZyZXFUcnVlLCBkdXR5Q3ljbGU6IGR1dHksIHB1bHNlVXMsIHBlcmlvZFVzLCB3aWR0aEV4YWN0OiB0cnVlIH0pO1xuICAgICAgICAgICAgICAgICAgICB9IGNhdGNoIHsgLyogaWdub3JlICovIH1cbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgIH0gY2F0Y2ggeyAvKiB0YXAgZmVlZCBuZXZlciBicmVha3MgdGhlIGRyYWluICovIH1cbiAgICB9XG5cbiAgICAvLyBDbG9zZWQtbG9vcCBwYWNlIHN0YXRlIChydW5uZXItbG9jYWw7IHRoZSBzaGFyZWQgYmFzZSBnb3Zlcm5vciBpblxuICAgIC8vIGFybS1ydW5uZXItYmFzZS50cyBvbmx5IGJyYWtlcyB3aGVuIHZpcnR1YWwgdGltZSBMRUFEUyB3YWxsIGJ5ID4xMjBtcyxcbiAgICAvLyBpdCBuZXZlciBhZGRzIGJ1ZGdldCB3aGVuIHRoZSBlbmdpbmUgZmFsbHMgYmVoaW5kKS4gQW5jaG9ycyBhcmVcbiAgICAvLyByZWJhc2VkIG9uIGJvb3QvY29tcGlsZSBzdGFsbHMgZXhhY3RseSBsaWtlIHRoZSBiYXNlIGdvdmVybm9yLlxuICAgIHByaXZhdGUgcGFjZVdhbGxBbmNob3IgPSAwO1xuICAgIHByaXZhdGUgcGFjZVNpbUFuY2hvciA9IDA7XG5cbiAgICBwcm90ZWN0ZWQgYnVkZ2V0Rm9yRGVsdGEoZGVsdGFNczogbnVtYmVyKTogbnVtYmVyIHtcbiAgICAgICAgY29uc3Qgbm93ID0gcGVyZm9ybWFuY2Uubm93KCk7XG4gICAgICAgIGNvbnN0IHNpbSA9IE51bWJlcih0aGlzLmdldFNpbXVsYXRlZFRpbWVNcygpKSB8fCAwO1xuICAgICAgICBjb25zdCBpbnN0clBlckd1ZXN0TXMgPSBNYXRoLm1heCgxLCBOdW1iZXIodGhpcy5jeWNsZXNQZXJNaWNyb3NlY29uZCgpKSB8fCAxNjgpICogMTAwMDtcbiAgICAgICAgY29uc3Qgc3BlZWQgPSBNYXRoLm1heCgwLjA1LCBOdW1iZXIodGhpcy5zcGVlZCkgfHwgMSk7XG4gICAgICAgIGlmICghdGhpcy5wYWNlV2FsbEFuY2hvcikge1xuICAgICAgICAgICAgdGhpcy5wYWNlV2FsbEFuY2hvciA9IG5vdztcbiAgICAgICAgICAgIHRoaXMucGFjZVNpbUFuY2hvciA9IHNpbTtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCB3YWxsTXMgPSBNYXRoLm1heCgwLCBub3cgLSB0aGlzLnBhY2VXYWxsQW5jaG9yKTtcbiAgICAgICAgbGV0IGVyck1zID0gd2FsbE1zICogc3BlZWQgLSBNYXRoLm1heCgwLCBzaW0gLSB0aGlzLnBhY2VTaW1BbmNob3IpO1xuICAgICAgICAvLyBQYWdlIGxvYWQgLyBjb21waWxlIC8gc3RvcHBlZCBzaW11bGF0aW9uIGNhbiBsZWF2ZSBtaW51dGVzIG9mXG4gICAgICAgIC8vIHdhbGwgd2l0aCB6ZXJvIGd1ZXN0IHRpbWU7IHJlYmFzZSBpbnN0ZWFkIG9mIHRyeWluZyB0byBjYXRjaCB1cC5cbiAgICAgICAgaWYgKGVyck1zID4gNTAwMCkge1xuICAgICAgICAgICAgdGhpcy5wYWNlV2FsbEFuY2hvciA9IG5vdztcbiAgICAgICAgICAgIHRoaXMucGFjZVNpbUFuY2hvciA9IHNpbTtcbiAgICAgICAgICAgIGVyck1zID0gMDtcbiAgICAgICAgfVxuICAgICAgICAvLyBTdGVhZHkgNTAwSy9tcyByZXRhaW5zIHRoZSBtZWFzdXJlZCBoZWFkcm9vbTsgdGhlIGVycm9yIHRlcm1cbiAgICAgICAgLy8gY2F0Y2hlcyB1cCBhZnRlciBhIENQVSBzdGFsbCBhbmQgYnJha2VzIHdoZW4gdGhlIGd1ZXN0IGxlYWRzLlxuICAgICAgICAvLyBGNCBnYWluIGlzIGRlbGliZXJhdGVseSBsb3cgKDAuMSk6IGF0IDAuNSB0aGUgY29ycmVjdGlvbiB6ZXJvZWRcbiAgICAgICAgLy8gdGhlIGJ1ZGdldCBieSB+NjBtcyBvZiBsZWFkLCBzbyBzaG9ydCBsb29wIHdpbmRvd3MgZmluaXNoZWRcbiAgICAgICAgLy8gcGF1c2VkIGF0L2JlbG93IDEuMHg7IGF0IDAuMSB0aGUgYmFzZSBnb3Zlcm5vcidzIDMwMG1zIGxlYWQgY2FwXG4gICAgICAgIC8vIChwYWNlTGVhZENhcE1zKSBpcyB0aGUgYnJha2UgdGhhdCBtYXR0ZXJzIGFuZCBzdXN0YWluZWQgcGFjZVxuICAgICAgICAvLyBzdGlsbCBjb252ZXJnZXMgdG8gc3BlZWTDl3dhbGwuIEtlZXAgdGhlIHByb3ZlbiA1MDBLL21zIHN0ZWFkeVxuICAgICAgICAvLyBoZWFkcm9vbSAoMXggZ3Vlc3QgdGltZSBuZWVkcyBvbmx5IH4xNjhLLzcySyBpbnN0ci9tczsgYSAzeFxuICAgICAgICAvLyByZXF1ZXN0IGxldHMgdGhlIGVuZ2luZSByZWNvdmVyIGZyb20gc2hvcnQgQ1BVIHN0YWxscyksIHRoZW5cbiAgICAgICAgLy8gbW9kdWxhdGUgd2l0aCB0aGUgcGFjZSBlcnJvci5cbiAgICAgICAgY29uc3Qgc3RlYWR5ID0gTWF0aC5tYXgoMCwgZGVsdGFNcykgKiA1MDAwMDAgKiBzcGVlZDtcbiAgICAgICAgY29uc3QgY29ycmVjdGlvbiA9IGVyck1zICogaW5zdHJQZXJHdWVzdE1zICogMC4xO1xuICAgICAgICByZXR1cm4gTWF0aC5mbG9vcihNYXRoLm1heCgwLCBzdGVhZHkgKyBjb3JyZWN0aW9uKSk7XG4gICAgfVxuXG4gICAgcHJvdGVjdGVkIG92ZXJyaWRlIHRpY2tJbnRlcnZhbE1zKCk6IG51bWJlciB7XG4gICAgICAgIC8vIDJtcyAobm90IHRoZSA4bXMgYmFzZSk6IHRoZSA4bXMgc2xlZXAgd2FzIH40MCUgb2YgZXZlcnkgdGlja1xuICAgICAgICAvLyB3YWxsIHdpdGggemVybyBndWVzdC10aW1lIHZhbHVlIChndWVzdCB0aW1lIGFkdmFuY2VzIG9ubHkgdmlhXG4gICAgICAgIC8vIGV4ZWN1dGUgY2FsbHMpLiBUaGUgcnVubmVyIGxpdmVzIGluIGEgd29ya2VyIHRocmVhZDsgMm1zIGtlZXBzXG4gICAgICAgIC8vIG1lc3NhZ2UvVUkgYnJlYXRoIHdoaWxlIHJldHVybmluZyB0aGUgd2FsbCB0byB0aGUgZW5naW5lLlxuICAgICAgICByZXR1cm4gMjtcbiAgICB9XG5cbiAgICBwcm90ZWN0ZWQgb3ZlcnJpZGUgcGFjZUxlYWRDYXBNcygpOiBudW1iZXIge1xuICAgICAgICAvLyBUaGUgRjQgZW5naW5lIGJ1cnN0cyB3ZWxsIGFoZWFkIG9mIHdhbGwgb24gbG9vcCB3b3JrbG9hZHNcbiAgICAgICAgLy8gKHRyYW5zbGF0ZWQgYmxvY2tzKTsgYSAxMjBtcyBsZWFkIGNhcCBzcGVuZHMgbXVjaCBvZiBhIHNob3J0XG4gICAgICAgIC8vIGJlbmNoIHdpbmRvdyBwYXVzZWQuIDMwMG1zIGtlZXBzIHN1c3RhaW5lZCBwYWNlIGF0IHNwZWVkw5d3YWxsXG4gICAgICAgIC8vICh0aGUgY2FwIHN0aWxsIGJyYWtlcykgd2hpbGUgbGV0dGluZyBidXJzdHMgZmluaXNoLlxuICAgICAgICByZXR1cm4gMzAwO1xuICAgIH1cblxuICAgIHByb3RlY3RlZCBtYXhCdWRnZXRQZXJUaWNrKCk6IG51bWJlciB7XG4gICAgICAgIC8vIDhNICgxLjJNIC0+IDRNIC0+IDZNIC0+IDhNKTogYm91bmRzIGEgc3RhbGxlZCB0YWIgd2hpbGUgbGV0dGluZ1xuICAgICAgICAvLyAxME0gKDEuMk0gLT4gNE0gLT4gNk0gLT4gOE0gLT4gMTBNKTogYm91bmRzIGEgc3RhbGxlZCB0YWIgd2hpbGVcbiAgICAgICAgLy8gbGV0dGluZyBlYWNoIHRpY2sgY292ZXIgfjYwIGd1ZXN0LW1zIGF0IHRoZSByYXRlIGFib3ZlLiBUaGVcbiAgICAgICAgLy8gZ292ZXJub3Igc3RpbGwgaG9sZHMgc3VzdGFpbmVkIGd1ZXN0IHRpbWUgdG8gc3BlZWQgeCB3YWxsLlxuICAgICAgICByZXR1cm4gNjBfMDAwXzAwMDtcbiAgICB9XG59XG4iXSwibWFwcGluZ3MiOiJBQXlCQSxTQUFTLGVBQWUsb0JBQW9CO0FBRTVDLFNBQVMsYUFBYSxxQkFBcUIseUJBQXlCO0FBQ3BFO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BR0s7QUFVUCxNQUFNLGFBQWEsQ0FBQyxPQUFPLE1BQU0sTUFBTSxPQUFPLEtBQUs7QUFDbkQsTUFBTSxhQUFhLENBQUMsUUFBUSxPQUFPLE1BQU0sT0FBTyxLQUFLO0FBQ3JELE1BQU0sY0FBYyxDQUFDLE9BQU8sTUFBTSxLQUFLO0FBQ3ZDLE1BQU0sY0FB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