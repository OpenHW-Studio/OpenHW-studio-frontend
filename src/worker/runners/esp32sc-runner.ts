/**
 * esp32sc-runner.ts — classic ESP32 DevKit board runner over the esp32sim
 * (xtensa LX6) WASM, driven through the direct WASM ABI proven by
 * `sperte/esp32sim/wasm/openhw-probe/{boot,bridge,components}-proof.mjs`.
 *
 * WHY A SECOND ESP32 RUNNER: `openhw-esp32` stays on esp32-emu (SAB worker
 * split mode). This board runs the SAME compiled Arduino merged-bin on a
 * different engine so the two can be A/B'd in the browser. Both runners are
 * isolated instances; no shared engine state.
 *
 * ENGINE RESOLUTION: there is no JS glue to import — esp32sim's WASM is
 * instantiated here from `/wasm/esp32sim-bridge.wasm` (byte-identical to
 * `src/engines/esp32sim/esp32sim-bridge.wasm` and the vendor mirror). The
 * pinned rebuilt bridge (sha256
 * b802bde6073936712bb86d5da54bffcd2beea76725bf65be120ea0273251a1ef) adds
 * esp32sim_bridge_touch_set (host touch-pad drive for guest touchRead)
 * over 5e0dabd7, which added
 * controller-framed I2C/SPI transaction exports to the artifact the clone's
 * boot/component proofs use for all four chips. Each chip
 * loads its OWN mask ROM from `/firmware/<chip>_rom.elf`. When esp32sim
 * becomes an npm package only these fetch pairs move; the runner ABI calls
 * and family registration stay put.
 *
 * CHIPS: classic esp32 (unchanged, board arg 'esp32'), ESP32-S3 ('none'),
 * ESP32-C3 ('esp32c3'), ESP32-C6 ('esp32c6'), ESP32-C5 ('esp32c5',
 * esp32sim_new_bridge — the pinned bridge accepts C5; ROM banner boots,
 * flash/app boot is blocked engine-side, see CHIP_CONFIG esp32c5) and
 * ESP32-S31 ('esp32s31', esp32sim_new_bridge — the pinned bridge accepts
 * S31 since 5e0dabd7) and ESP32-P4 ('esp32p4', plain esp32sim_new fallback
 * on the pinned bridge — its new_bridge allowlist predates engine
 * 56ad4bd8 and refuses P4 names; see CHIP_CONFIG esp32p4). Selection
 * comes from the board type / chip attr via `execute.ts`; classic
 * remains the default.
 * S31 since 5e0dabd7) and ESP32-H2 ('esp32h2', registration-only — the
 * pinned bridge predates the H2 factory until the esp32h2 engine crate
 * merges; see CHIP_CONFIG esp32h2). Selection comes from the board type / chip attr via
 * `execute.ts`; classic remains the default.
 *
 * FIRMWARE CONTRACT: boardHexMap carries base64 of the backend's
 * `<sketch>.ino.merged.bin` — a full 4 MB flash image (bootloader@0x1000,
 * partitions@0x8000, app@0x10000). It is loaded with `esp32sim_load(kind=5)`
 * after the mask ROM (`kind=0`). Intel HEX text (compiler `hex` artifact) is
 * parsed into the same flat image. MicroPython is NOT bridged here.
 *
 * PROVEN / NOT PROVEN (see boards-registry family `esp32sc`):
 *   PROVEN  boot to setup()/loop(), guest serial TX, guest millis()/delay().
 *   PROVEN  classic `esp32sim_new_bridge` now creates the machine; all 17
 *           bridge exports are reachable. The runner drives GPIO readback /
 *           input, controller-framed I2C + SPI transactions (real START/STOP
 *           and RW, no byte-pattern guessing), ADC source and I2S PCM through
 *           those exports and feeds the shared bus bridges (`bus-bridge.ts`)
 *           from host-captured guest traffic.
 *   GAP     no RMT/one-wire transaction export (DS18B20, DHT22, NeoPixel
 *           cells stay explicitly skipped; `esp32sim_bridge_gpio_schedule`
 *           exists but stock-timing DHT decode is unproven in-engine — see
 *           the esp32sim clone's OPENHW_INTEGRATION.md §14 spec).
 *   CAMERA  esp32cam preset boots the engine's ai-thinker-cam board (OV2640
 *           SCCB + DVP/I2S DMA model) and loads a deterministic 160x120 PPM
 *           host still with esp32sim_load(kind=7) before boot.
 *   STATS   esp32sim_jit_stats is read once after boot and logged (also
 *           exposed as the engine worker's `stats` op).
 *   BLE     opt-in built-in virtual controller (board attrs ble:1, bleElfUrl,
 *           bleNearby, bleConnect): the runner installs the VHCI hooks from a
 *           symbol-only ELF that matches the bundled firmware. Forwarded HCI
 *           is opt-in too: `bleForwardMode` (1 external, 2 Bluedroid compat)
 *           plus `bleHciRelayUrl` (a ws:// endpoint speaking one H4 packet per
 *           binary frame, Bumble's ws-server framing). The same H4 path is
 *           reachable from the worker's ble-forward / ble-hci-rx /
 *           ble-hci-relay ops; no socket or extra WASM call exists when off.
 *   NETWORK  optional frame-level unified-gateway relay (ethernet relay ABI),
 *           OFF unless the board config carries gatewayUrl / gateway:1. With
 *           it off there is no socket, no poll and no extra WASM call.
 *           Board attr `wifiSta` (ssid=...,psk=...) instead joins the guest's
 *           OWN access point as a virtual station (gateway stays DHCP client);
 *           absent, the built-in AP path above is used. With `wifiSta` set,
 *           startGateway also sends the exact text token `AP_OWNER` on the
 *           gateway socket (queued pre-open via GatewayLink.sendText); the
 *           unified gateway accepts that exact string (hub.go) and yields
 *           DHCP/VN feed for the claimed guest AP before the guest's first
 *           ARP. Its ARP-snoop claim from 192.168.4.1 remains the fallback.
 *   THREAD   optional 802.15.4 relay (C6 only), OFF unless board attr
 *           `thread:1` (or `threadGatewayUrl`). Frames pump through the
 *           gateway's thread room as [channel][rssi i8][PSDU, no FCS] binary
 *           messages; injection uses esp32sim_radio154_receive_ch. The dumb
 *           Go thread room (ble_thread.go) forwards binary frames only and
 *           has no pending/control convention, so frame-pending is NOT a
 *           wire message: use the public `threadSetPending(shortAddr,
 *           pending)` method (esp32sim_radio154_set_pending, explicit calls
 *           only — pumpThread never calls it per frame), or the board attr
 *           `threadPending` (comma list of short addrs, `0x..` hex or
 *           decimal) applied once in startThread after socket setup.
 *           Default (attr unset/empty) = no ABI call, current behaviour.
 *   CAN     optional TWAI relay, OFF unless board attr `can:1` (or an explicit
 *           `canGatewayUrl`); `canCtrl` picks the default RX controller index
 *           (0). One binary WS frame per CAN frame on the gateway's
 *           /api/can-gateway room (?sessionId=): [ctrl u8][id u32le]
 *           [flags u8][len u8][data] — flags 1 ext / 2 rtr / 4 fd / 8 brs
 *           (engine ABI bits); len is the engine frame length AND the count
 *           of data bytes that follow, except for a remote frame where no
 *           data bytes follow and len is the requested length. TX drains via
 *           esp32sim_can_*; gateway frames inject via esp32sim_can_receive.
 *           Unset `can` = no socket and no CAN ABI call at all.
 *           Board attr `canPeer:1` instead (or additionally) enables the
 *           built-in virtual peer ported from the retired esp32-emu runner:
 *           no socket, pumpCan drains guest TX and surfaces each frame on
 *           the serial tap as `HOST_TWAI_TX:id=…,dlc=…,b0=…`, and one
 *           standard peer frame (id 0x123, DE AD BE EF) is injected via
 *           esp32sim_can_receive every second (rc 3 pre-install retries
 *           are dropped by the engine, exactly as a real bus would).
 *           Neither attr = no socket and no CAN ABI call at all.
 *   USB     optional page-as-host on an S3-class USB-OTG port (board attr
 *           `usb:1`): the runner attaches the virtual host (unpowered) before
 *           boot, then after boot drives VBUS on -> port reset -> chapter-9
 *           enumeration (GET_DESCRIPTOR device at mps 8..64, SET_ADDRESS,
 *           configuration, SET_CONFIGURATION, CDC SET_LINE_CODING + DTR)
 *           through the esp32sim_usb_* ABI, one request in flight driven from
 *           stepBudget. Guest CDC bulk-IN is forwarded to the serial tap and
 *           console lines; board attr `usbEcho` (text) is sent once as bulk
 *           OUT to the guest's CDC endpoint after enumeration. Chips without
 *           a USB-OTG port report diag().usb.state='unsupported'. The UART
 *           serial input path (esp32sim_in_text) still feeds UART0 only; it
 *           does not reach a CDC guest unless the firmware bridges the two.
 *   RADIUS  optional Wi-Fi Enterprise EAP relay, OFF unless board attr
 *           `wifiRadius:1` (needs the gateway AP path with an enterprise
 *           mode — `wifiMode=wpa2-ent|wpa3-ent` appended as mode=... to the
 *           esp32sim_wifi spec in startGateway; the wifiSta guest-AP spec has
 *           no mode= key in the engine and cannot host this). The runner
 *           enables esp32sim_wifi_radius, then pumps raw EAP packets both
 *           ways over the gateway /api/radius-gateway room: guest->gateway
 *           frames are raw EAP packets; gateway->runner frames are raw EAP
 *           packets too, EXCEPT a PMK delivery frame [0x01][key 32|64]
 *           (gateway canonical; total length 33/65 disambiguates it from a
 *           plain EAP packet). PMK frames go to
 *           esp32sim_wifi_radius_pmk, plain frames to _radius_receive.
 */
import { ArmRunnerBase, importEngine } from './arm-runner-base.ts';
import { AVRRunnerOptions } from '../registries/component-registry.ts';
import { createI2CBridge, createSPIBridge, collectI2CSlaveAddresses, spiBusForSck } from '../bus-bridge.ts';
import { GatewayLink, GATEWAY_DEFAULT_URL, resolveGatewayUrl } from '../net/gateway-link.ts';

const WASM_URL = '/wasm/esp32sim-bridge.wasm';
const MICROPYTHON_BASE_URL = '/firmware/micropython_esp32.bin';
/** Max cycles per esp32sim_run call. The worker entry uses the same 1 M slice. */
const RUN_SLICE = 1_000_000;

/**
 * Chip config for every board that shares this runner. The board argument is
 * the one proven by the clone's boot/component proofs:
 *   classic → 'esp32' (Xtensa LX6), S3 → 'none' (the bare-module factory),
 *   C3 → 'esp32c3', C6 → 'esp32c6', C5 → 'esp32c5', S31 → 'esp32s31',
 *   P4 → 'esp32p4' (rev < 3).
 * Each chip has its OWN mask ROM; mixing them fails before setup().
 * The runner ABI (GPIO/I2C/SPI/PWM/ADC/I2S bridge) is identical across chips.
 */
type Esp32ChipKey = 'esp32' | 'esp32s3' | 'esp32c3' | 'esp32c6' | 'esp32c5' | 'esp32s31' | 'esp32p4' | 'esp32h2' | 'esp32cam';
interface Esp32ChipConfig {
  board: string;
  romUrl: string;
  flashMb: number;
  psramMb: number;
  cpuHz: number;
  family: string;
  /** GPIO numbers wired to ADC1/ADC2 on this chip (host potentiometer cells). */
  adcPins: number[];
}
const CHIP_CONFIG: Record<Esp32ChipKey, Esp32ChipConfig> = {
  esp32: {
    board: 'esp32', romUrl: '/firmware/esp32sc_rev300_rom.elf',
    flashMb: 4, psramMb: 0, cpuHz: 240_000_000, family: 'esp32sc',
    adcPins: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, 32, 33, 34, 35, 36, 37, 38, 39],
  },
  esp32s3: {
    board: 'none', romUrl: '/firmware/esp32s3_rev0_rom.elf',
    flashMb: 4, psramMb: 2, cpuHz: 240_000_000, family: 'esp32s3',
    adcPins: Array.from({ length: 20 }, (_, i) => i + 1),
  },
  esp32c3: {
    board: 'esp32c3', romUrl: '/firmware/esp32c3_rev3_rom.elf',
    flashMb: 4, psramMb: 0, cpuHz: 160_000_000, family: 'esp32c3',
    adcPins: Array.from({ length: 11 }, (_, i) => i),
  },
  esp32c6: {
    board: 'esp32c6', romUrl: '/firmware/esp32c6_rev0_rom.elf',
    flashMb: 4, psramMb: 0, cpuHz: 160_000_000, family: 'esp32c6',
    adcPins: Array.from({ length: 8 }, (_, i) => i),
  },
  // ESP32-C5 (RISC-V RV32IMAC, 240 MHz = esp32c5 periph::CPU_HZ): bare-module
  // board arg 'esp32c5', own mask ROM (espressif esp-rom-elfs, sha256
  // 34141e69...), 4 MiB flash (the backend merged.bin for esp32c5 is exactly
  // 4 MiB, bootloader@0x2000 + ptable@0x8000 + app@0x10000), no PSRAM on a
  // bare module. adcPins 0..5: engine SocBus::adc_set_raw accepts pads 0..=5
  // only (6 SARADC channels, esp32c5 soc.rs:310-312). ENGINE GAP (probed on
  // pinned bridge a4f5f315, Node + native CLI): the mask ROM banner boots
  // but then stops at boot:0x0 (USB_BOOT) "wait usb download" — the C5
  // boot-mode source is not modelled (strap sweeps and pre-boot pin drives
  // leave boot:0x0 unchanged), so compiled sketches never execute here yet;
  // see boards-registry family esp32c5 limit 'no-flash-boot'. The ROM ELF
  // also needs the .eh_frame PT_LOAD skip in loadFirmware (below).
  esp32c5: {
    board: 'esp32c5', romUrl: '/firmware/esp32c5_rev0_rom.elf',
    flashMb: 4, psramMb: 0, cpuHz: 240_000_000, family: 'esp32c5',
    adcPins: Array.from({ length: 6 }, (_, i) => i),
  },
  // ESP32-S31 (RISC-V RV32IMAFC dual-core, 320 MHz = esp32s31 S31::CPU_HZ):
  // bare-module board arg 'esp32s31', own mask ROM, 2 MiB flash (the
  // committed hello image's size; engine devkit_sized accepts 1/2/4/8/16),
  // no PSRAM on a bare module. The pinned bridge (5e0dabd7) accepts S31:
  // probed 2026-12-13, new_bridge('esp32s31') -> non-null machine at
  // 320 MHz with bridge_i2c_set rc=0, so loadFirmware creates this chip
  // with esp32sim_new_bridge like C6 (wireBusBridges attaches host
  // devices unconditionally after creation). adcPins stays empty: no
  // host-bridge ADC cell exists for this chip yet.
  esp32s31: {
    board: 'esp32s31', romUrl: '/firmware/esp32s31_rev0_rom.elf',
    flashMb: 2, psramMb: 0, cpuHz: 320_000_000, family: 'esp32s31',
    adcPins: [],
  },
  // ESP32-P4 (RISC-V, 360 MHz = esp32p4 periph::CPU_HZ,
  // esp32p4/src/periph.rs:19): bare-module board arg 'esp32p4' (rev < 3,
  // ECO0 mask ROM esp32p4_rev0_rom.elf, sha256 948f2c7d... — the ROM the
  // committed rev<3 hello parts expect, engine goldens hello_world_p4),
  // 2 MiB flash (engine goldens p4_run_on --flash-mb 2 + web/wasm/fw/
  // p4-hello.json flash_mb 2/psram_mb 0; the assembled FIXEDBIN image is
  // exactly 2 MiB, bootloader@0x2000 + ptable@0x8000 + app@0x10000), no
  // PSRAM on a bare module. adcPins stays empty: no host-bridge ADC cell
  // exists for this chip (see the factory fallback in loadFirmware).
  // The same flashMb=2 serves backend-compiled Arduino sketches:
  // BOARD_FQBN.esp32p4 = esp32p4:FlashSize=2M,PartitionScheme=minimal
  // (core 3.3.10 boards.txt:543-545 + :480-481) yields an exactly-2 MiB
  // minimal-partition merged.bin; FlashSize=2M alone keeps default.csv
  // partitions and fails in-engine ("partition 3 invalid ... exceeds
  // flash chip size 0x200000", Node-probed 2026-12-14). loadFirmware
  // pads/truncates every image to flashMb before kind-5 load, so the
  // FIXEDBIN hello and the Arduino merged.bin share this one config.
  // PINNED-BRIDGE GAP (probed 2026-12-14, Node, pinned wasm a4f5f315):
  // esp32sim_new_bridge('esp32p4'/'p4') returns null — the pin predates
  // engine 56ad4bd8, which added the P4 names to the bridge allowlist
  // in source only ("No wasm binary rebuilt") — while the plain
  // esp32sim_new('esp32p4') constructs at 360 MHz and boots the hello
  // image to 'Hello world!' (ESP-ROM:esp32p4-20230811). loadFirmware
  // therefore falls back to esp32sim_new for this chip only and sets
  // bridgeLive=false (no host wiring/drain). The rev0 ROM needs no
  // .eh_frame skip: .eh_frame is inside a LOAD at vaddr 0x40000000 and
  // the vaddr-0 LOADs carry filesz 0 (readelf -l), unlike esp32c5.
  esp32p4: {
    board: 'esp32p4', romUrl: '/firmware/esp32p4_rev0_rom.elf',
    flashMb: 2, psramMb: 0, cpuHz: 360_000_000, family: 'esp32p4',
    adcPins: [],
  },
  // ESP32-H2 (RISC-V RV32IMA single-core, 96 MHz): C6's sibling — BLE +
  // IEEE 802.15.4, NO Wi-Fi. Bare-module board arg 'esp32h2' (assumed factory
  // name; engine crate agent/esp32h2-crate had not landed at registration —
  // verify against wasm/src/lib.rs on that branch when it merges), own mask
  // ROM (espressif esp-rom-elfs 20241011, sha256 f3aa0a03...), 4 MiB flash
  // (arduino-esp32 3.3.10 boards.txt:615 esp32h2.build.flash_size=4MB
  // default), no PSRAM (IDF v5.5.4 esp32h2 soc_caps.h carries no PSRAM caps;
  // bare module like C6). cpuHz 96 MHz: IDF esp_system Kconfig.cpu default
  // ESP_DEFAULT_CPU_FREQ_MHZ_96 + boards.txt:614 esp32h2.build.f_cpu=96000000L.
  // adcPins stays empty: the engine pin definitions do not exist yet (crate
  // unmerged), so no host-bridge ADC cell is claimed (S31 precedent).
  // ENGINE GAP: pinned bridge WASM predates the H2 factory, so construct
  // returns null until the esp32h2 crate merges + bridge repin; see
  // boards-registry family esp32h2 limit 'no-engine-crate'.
  esp32h2: {
    board: 'esp32h2', romUrl: '/firmware/esp32h2_rev0_rom.elf',
    flashMb: 4, psramMb: 0, cpuHz: 96_000_000, family: 'esp32h2',
    adcPins: [],
  },
  // AI-Thinker ESP32-CAM: same classic LX6 silicon + mask ROM as esp32,
  // 4 MB flash + 4 MB PSRAM, but board arg 'ai-thinker-cam' so the engine
  // attaches its OV2640 SCCB + DVP/I2S DMA camera model (board arg 'esp32'
  // is the bare dev board: no sensor, esp_camera_init fails 0x106). The
  // host still is loaded with esp32sim_load(kind=7) in loadFirmware; frame
  // limits (fixed ~10 FPS, raw RGB565/YUV422 or host baseline JPEG) are the
  // engine's, see OPENHW_INTEGRATION.md §14 in the esp32sim clone.
  esp32cam: {
    board: 'ai-thinker-cam', romUrl: '/firmware/esp32sc_rev300_rom.elf',
    flashMb: 4, psramMb: 4, cpuHz: 240_000_000, family: 'esp32_cam',
    adcPins: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27, 32, 33, 34, 35, 36, 37, 38, 39],
  },
};

/** The board type / chip attr chooses the engine chip. Classic stays the
 *  default so no existing esp32sc circuit or test changes behavior. */
function resolveChip(options: any): Esp32ChipKey {
  const raw = String(options?.chip || options?.boardType || '').toLowerCase();
  // S31 first: 'esp32s31' contains 'esp32s3'.
  if (raw.includes('esp32s31') || raw === 's31') return 'esp32s31';
  if (raw.includes('esp32s3') || raw === 's3') return 'esp32s3';
  // C5 before C3/C6: 'esp32c5' contains neither token, so this is ordering
  // hygiene only (a future 'c'-prefix check must not swallow C5 first).
  if (raw.includes('esp32c5') || raw === 'c5') return 'esp32c5';
  if (raw.includes('esp32c3') || raw === 'c3') return 'esp32c3';
  if (raw.includes('esp32c6') || raw === 'c6') return 'esp32c6';
  // P4: 'esp32p4' contains none of the esp32s3/esp32c3/esp32c6/esp32c5/
  // esp32s31 tokens above, so there is no substring hazard vs those rows;
  // the explicit check only has to beat the generic classic fallback.
  if (raw.includes('esp32p4') || raw === 'p4') return 'esp32p4';
  // H2 explicit before the generic 'esp32' default: 'esp32h2' contains no
  // esp32s*/esp32c* token, but without this check it would fall through to
  // classic 'esp32' below. Bare alias 'h2' mirrors the c3/c6/s3 shorthands.
  if (raw.includes('esp32h2') || raw === 'h2') return 'esp32h2';
  if (raw.includes('esp32-cam') || raw.includes('esp32_cam') || raw.includes('esp32cam')) return 'esp32cam';
  return 'esp32';
}

/** ESP32-C5 mask-ROM load workaround: esp32c5_rev0_rom.elf carries a
 *  PT_LOAD for .eh_frame at vaddr 0 (unlike the C6 ROM), which the shared
 *  esp_soc loader rejects ("load: address 0x00000000 not mapped"), so the
 *  whole kind-0 load fails and the ROM never runs. The engine's own
 *  external boot test (esp32c5/tests/boot_proof.rs
 *  external_c5_mask_rom_boots_to_serial) skips that one segment for the
 *  same reason. Mirror it here: rewrite that single program header's
 *  vaddr/paddr to the C5 flash window base (0x42000000), where
 *  SocBus::load_bytes no-ops — nothing ever reads .eh_frame. Defensive:
 *  any malformed/truncated header returns the bytes unchanged (the load
 *  then fails exactly as before, never a runner throw). Retires itself if
 *  a future ROM ELF ships the segment at a real address. */
function skipC5EhFrameLoad(rom: Uint8Array): Uint8Array {
  try {
    if (rom.length < 52 || rom[0] !== 0x7f || rom[1] !== 0x45 || rom[2] !== 0x4c || rom[3] !== 0x46) return rom;
    const dv = new DataView(rom.buffer, rom.byteOffset, rom.byteLength);
    const phoff = dv.getUint32(28, true);
    const phentsize = dv.getUint16(42, true);
    const phnum = dv.getUint16(44, true);
    if (!phoff || phentsize < 32 || phnum > 256) return rom;
    const out = new Uint8Array(rom);
    const odv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    for (let i = 0; i < phnum; i++) {
      const o = phoff + i * phentsize;
      if (o + 32 > rom.length) break;
      const type = dv.getUint32(o, true);
      const vaddr = dv.getUint32(o + 8, true);
      const filesz = dv.getUint32(o + 16, true);
      if (type === 1 && vaddr === 0 && filesz > 0) {
        odv.setUint32(o + 8, 0x42000000, true);
        odv.setUint32(o + 12, 0x42000000, true);
      }
    }
    return out;
  } catch { return rom; }
}

/** Board attr `threadPending`: comma-separated short addresses (`0x..` hex
 *  or plain decimal) that have data pending at boot. Syntactically valid
 *  numbers are returned as-is (even >0xffff, so `threadSetPending` can
 *  report them as rc 2); empty/garbage tokens are ignored. */
export function parseThreadPendingAttr(raw: unknown): number[] {
    if (raw == null) return [];
    const out: number[] = [];
    for (const tok of String(raw).split(',')) {
        const t = tok.trim();
        if (!t) continue;
        if (/^0x[0-9a-fA-F]+$/i.test(t)) out.push(parseInt(t, 16));
        else if (/^\d+$/.test(t)) out.push(parseInt(t, 10));
    }
    return out;
}

/** Truthy board-attr flag (`1`/`true`/`on`, case-insensitive). Anything else,
 *  including unset, is off — the opt-in subsystems then make no socket and
 *  no ABI call. */
export function truthyBoardAttr(raw: unknown): boolean {
    const s = String(raw ?? '').trim().toLowerCase();
    return s === '1' || s === 'true' || s === 'on';
}

/** Board attr `canCtrl`: default CAN controller index for gateway/RX frames.
 *  A plain integer 0..255; anything else (unset included) means controller 0. */
export function parseCanCtrlAttr(raw: unknown): number {
    const n = Number(String(raw ?? '').trim());
    return Number.isInteger(n) && n >= 0 && n <= 255 ? n : 0;
}

/** Derive a sibling gateway endpoint (`/api/can-gateway`, `/api/radius-gateway`)
 *  from the resolved network-gateway URL, mirroring startThread: replace the
 *  `/api/network-gateway` suffix when present, else the :5099 fallback host. */
export function deriveSiblingGatewayUrl(netUrl: string, sibling: string): string {
    const u = String(netUrl || '').trim();
    if (u.includes('/api/network-gateway')) return u.replace('/api/network-gateway', sibling);
    return '';
}

/** Engine CAN flags bitmask (1 ext, 2 rtr, 4 fd, 8 brs) from the booleans the
 *  engine worker's `{op:'can'}` shape carries. */
export function canFlagsOf(f: { ext?: boolean; rtr?: boolean; fd?: boolean; brs?: boolean } | null | undefined): number {
    return (f?.ext ? 1 : 0) | (f?.rtr ? 2 : 0) | (f?.fd ? 4 : 0) | (f?.brs ? 8 : 0);
}

export interface CanWireFrame { ctrl: number; id: number; flags: number; len: number; data: Uint8Array }

/** CAN gateway wire format, one binary WS frame per CAN frame:
 *  [ctrl u8][id u32le][flags u8][len u8][data]. `len` is the engine frame
 *  length and the count of data bytes following the 7-byte header, except
 *  for a remote frame (flags & 2), where no data bytes follow and `len` is
 *  the requested length handed to esp32sim_can_receive. */
export function buildCanWireFrame(ctrl: number, id: number, flags: number, data: Uint8Array): Uint8Array {
    const payload = (flags & 2) ? new Uint8Array(0) : data;
    const out = new Uint8Array(7 + payload.length);
    out[0] = ctrl & 0xff;
    new DataView(out.buffer).setUint32(1, id >>> 0, true);
    out[5] = flags & 0xff;
    // Remote frame: len carries the requested length, no data bytes follow.
    out[6] = ((flags & 2) ? data.length : payload.length) & 0xff;
    out.set(payload, 7);
    return out;
}

/** Parse one CAN gateway frame (see buildCanWireFrame). Returns null on any
 *  malformed frame: too short, length byte inconsistent with the payload
 *  present, data over 64 bytes, or an identifier out of range for its
 *  format (11-bit standard / 29-bit extended). The ABI stays the final
 *  authority (classic controllers refuse FD / >8-byte frames with rc 2). */
export function parseCanWireFrame(msg: Uint8Array): CanWireFrame | null {
    if (!msg || msg.length < 7) return null;
    const ctrl = msg[0];
    const id = new DataView(msg.buffer, msg.byteOffset).getUint32(1, true);
    const flags = msg[5];
    const len = msg[6];
    if (len > 64) return null;
    if ((flags & 1) ? id > 0x1fffffff : id > 0x7ff) return null;
    const present = (flags & 2) ? 0 : len;
    if (msg.length !== 7 + present) return null;
    return { ctrl, id, flags, len, data: msg.slice(7) };
}

/** RADIUS gateway PMK-delivery frame (gateway canonical, radius.go
 *  pmkControlFrame): [0x01][key 32|64]. Ambiguity vs a raw EAP packet is
 *  resolved exactly as the gateway defines it: total length 33 or 65 with
 *  first byte 0x01 is key delivery (a genuine EAP Request of those exact
 *  lengths is therefore shadowed — accepted gateway semantics). */
export const RADIUS_PMK_PREFIX = 0x01;

/** Build a RADIUS gateway PMK-delivery frame (32-byte PMK or 64-byte MSK;
 *  the engine uses the first 32 bytes of an MSK). Null for other lengths. */
export function buildRadiusPmkFrame(key: Uint8Array): Uint8Array | null {
    if (!key || (key.length !== 32 && key.length !== 64)) return null;
    const out = new Uint8Array(1 + key.length);
    out[0] = RADIUS_PMK_PREFIX;
    out.set(key, 1);
    return out;
}

/** Parse one gateway->runner RADIUS frame: a PMK-delivery frame (above) or a
 *  plain raw EAP packet (4..2048 bytes, EAP code 1..4). Null when neither. */
export function parseRadiusGatewayFrame(msg: Uint8Array): { kind: 'pmk'; key: Uint8Array } | { kind: 'eap'; data: Uint8Array } | null {
    if (!msg || msg.length < 4) return null;
    if (msg[0] === RADIUS_PMK_PREFIX && (msg.length === 33 || msg.length === 65)) {
        return { kind: 'pmk', key: msg.slice(1) };
    }
    if (msg.length > 2048 || msg[0] < 1 || msg[0] > 4) return null;
    return { kind: 'eap', data: msg.slice() };
}

/** Board attr `wifiMode` -> the engine `mode=` token for esp32sim_wifi, or ''
 *  when unset/invalid. Allowlist mirrors esp_soc ApSecurity::from_mode; an
 *  unlisted value is dropped (previous behaviour, no mode=) rather than
 *  letting the engine refuse the whole AP spec. Never appended to the
 *  wifiSta spec: StaConfig::parse has no mode= key and would refuse it. */
export function sanitizeWifiMode(raw: unknown): string {
    const s = String(raw ?? '').trim().toLowerCase();
    const ok = ['open', 'wpa2-psk', 'wpa2', 'wpa3-psk', 'wpa3', 'sae', 'wpa2-wpa3-psk', 'mixed',
        'wpa2-ent', 'wpa2-enterprise', 'enterprise', 'wpa3-ent', 'wpa3-enterprise'];
    return ok.includes(s) ? s : '';
}

function b64ToU8(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/** Intel HEX → flat flash image (same parser as esp32-runner; record types
 *  00 data, 01 EOF, 02 ext segment, 04 ext linear). */
function intelHexToU8(text: string, size: number): Uint8Array {
    const out = new Uint8Array(size).fill(0xff);
    let base = 0;
    for (const line of text.split(/\r?\n/)) {
        const s = line.trim();
        if (!s.startsWith(':') || s.length < 11) continue;
        const n = parseInt(s.slice(1, 3), 16);
        const addr = parseInt(s.slice(3, 7), 16);
        const type = parseInt(s.slice(7, 9), 16);
        if (type === 0) {
            const at = base + addr;
            for (let i = 0; i < n; i++) {
                const v = parseInt(s.slice(9 + i * 2, 11 + i * 2), 16);
                if (at + i < size) out[at + i] = v;
            }
        } else if (type === 1) break;
        else if (type === 2) base = parseInt(s.slice(9, 13), 16) << 4;
        else if (type === 4) base = parseInt(s.slice(9, 13), 16) << 16;
    }
    return out;
}

/**
 * Minimal equivalent of esp32sim's `web/wasm/jit.mjs` host. The WASM module
 * imports exactly three env functions: host_jit_compile, host_jit_release and
 * host_log. JIT compilation failures are safe (return 0 → the engine
 * interprets that block), so this host never fails a boot.
 */
function createJitHost() {
    const free: number[] = [];
    const live = new Map<number, number>();
    let w: any = null;
    const stats = { compiled: 0, failed: 0, released: 0, compileMs: 0 };
    const imports = {
        host_jit_compile(ptr: number, len: number): number {
            const start = performance.now();
            try {
                const bytes = new Uint8Array(w.memory.buffer, ptr, len).slice();
                const module = new WebAssembly.Module(bytes);
                const instance = new WebAssembly.Instance(module, {
                    env: { memory: w.memory, table: w.__indirect_function_table },
                });
                const slot = free.length ? free.pop()! : w.__indirect_function_table.grow(1);
                w.__indirect_function_table.set(slot, (instance.exports as any).run);
                live.set(slot, len);
                stats.compiled++;
                return slot;
            } catch {
                stats.failed++;
                return 0;
            } finally {
                stats.compileMs += performance.now() - start;
            }
        },
        host_jit_release(slot: number): void {
            if (!live.has(slot)) return;
            live.delete(slot);
            try { w.__indirect_function_table.set(slot, null); } catch { /* ignore */ }
            free.push(slot);
            stats.released++;
        },
    };
    return {
        imports,
        stats,
        attach(instanceExports: any) { w = instanceExports; },
    };
}

export class Esp32ScRunner extends ArmRunnerBase {
    protected uartTxPins = ['1', 'D1', 'TX', 'TX0', 'GPIO1'];
    protected uartRxPins = ['3', 'D3', 'RX', 'RX0', 'GPIO3'];

    private w: any = null;              // WASM exports
    private emu = 0;                    // esp32sim emulator handle
    private jit = createJitHost();
    private txQueue: number[] = [];
    private logs: string[] = [];
    private boards: any[] = [];
    private bootRc = -1;
    private runRc = 0;
    private bootAt = 0;
    /** Diagnostic counters surfaced on request via console (worker side). */
    private outMessages = 0;
    private insnsAtBoot = 0;
    /** esp32sim_jit_stats read+log once per boot (see logJitStatsOnce). */
    private jitStatsLogged = false;
    /** Which esp32sim chip this board boots. Set from board type/chip attr. */
    private chip: Esp32ChipKey = 'esp32';
    private pyScript = '';
    private isMicroPython = false;
    private pyPromptSeen = false;
    private pyUartTail = '';
    private pyPendingLines: string[] = [];
    private pyQueue = '';
    private pyQueuePos = 0;
    private pyWaitingPrompt = false;
    private pyInjectAttempts = 0;
    private pyLastPumpMs = 0;
    /** False only on the esp32p4 plain-factory fallback (pinned bridge
     *  refuses P4 names): host wiring/drain are then skipped entirely.
     *  Reset to true on every loadFirmware factory attempt. */
    private bridgeLive = true;

    protected engine = this.makeEngine();

    private get cfg(): Esp32ChipConfig { return CHIP_CONFIG[this.chip] || CHIP_CONFIG.esp32; }

    constructor(
        hexData: string,
        componentsDef: any[],
        wiresDef: any[],
        onStateUpdate: (state: any) => void,
        options: AVRRunnerOptions & { pyScript?: string; gatewayUrl?: string; sessionId?: string } = {},
    ) {
        // Telemetry-only wrapper: esp32sc's base simTimeMs is already guest
        // cycles ÷ 240 MHz, so just mirror it as `guestMs` on the state
        // message. No runner pacing is changed.
        const self: { runner?: Esp32ScRunner } = {};
        super(hexData, componentsDef, wiresDef, (state: any) => {
            if (state && state.type === 'state' && self.runner) {
                try {
                    const guestMs = Number(state.simTimeMs);
                    if (Number.isFinite(guestMs) && guestMs >= 0) {
                        state.perf = { ...(state.perf || {}), guestMs };
                    }
                } catch { /* telemetry never breaks the state channel */ }
            }
            onStateUpdate(state);
        }, options);
        self.runner = this;
        try { this.pyScript = String((options as any)?.pyScript || ''); } catch { this.pyScript = ''; }
        this.chip = resolveChip(options);
        this.firmwareElfBase64 = typeof (options as any)?.firmwareElf === 'string'
            ? (options as any).firmwareElf : '';
        try {
            for (const w of (wiresDef || [])) {
                const ends = [String((w as any)?.from || ''), String((w as any)?.to || '')];
                const boardEnd = ends.find((e) => e.startsWith(`${this.boardId}:`));
                const other = ends.find((e) => e !== boardEnd);
                if (!boardEnd || !other) continue;
                const otherPin = String(other.split(':')[1] || '');
                if (!/^(sda|scl)$/i.test(otherPin)) continue;
                const pin = this.pinNumber(boardEnd.split(':')[1]);
                if (pin >= 0) this.i2cBusPins.add(pin);
            }
        } catch { /* pin scan never breaks construction */ }
        try {
            for (const c of (componentsDef || [])) {
                if (c && c.id !== undefined) this.compAttrById.set(String(c.id), (c as any).attrs || {});
            }
            const o = options as any;
            if (o?.gatewayUrl) this.netGatewayUrl = String(o.gatewayUrl).trim();
            if (o?.sessionId) this.netRoom = String(o.sessionId).trim();
            if (typeof o?.onBleHciTx === 'function') this.bleHciTxHook = o.onBleHciTx;
        } catch { /* attrs snapshot never breaks construction */ }
        void this.boot(this.cfg.family);
    }

    /** Board GPIOs wired to a host I2C SDA/SCL line. I2C is open-drain: an
     *  unaddressed slave model reports 0 V on SDA, which must NOT be injected
     *  as a constant LOW into the guest — the classic ESP32 I2C peripheral
     *  refuses to enable when SCL/SDA read low, so Wire.begin() silently
     *  fails and no display/sensor traffic ever reaches the bridge. The
     *  shared base runner pushes every component pin voltage, so keep these
     *  two lines at their idle-HIGH pull-up level here. */
    private i2cBusPins = new Set<number>();

    private compAttrById = new Map<string, any>();
    /** Optional host-bus bridges (only when wired components claim a bus). */
    private i2cBridge: any = null;
    private spiBridge: any = null;
    private spiDcEntries: Array<{ inst: any; dcGpios: Set<number>; csGpios: Set<number> }> = [];
    /** Engine hosts with synchronous SPI slaves (replies answered in-engine;
     *  JS exchange replies must not be staged for them). */
    private spiSlaveHosts = new Set<number>();
    /** Board GPIOs wired to NeoPixel DIN pins (RMT frame replay targets). */
    private neoGpios = new Set<number>();
    private spiEdgeStash: Array<{ gpio: number; high: boolean }> = [];
    private spiDcCarry = false;
    private spiDcApplied: boolean | null = null;
    private i2cAddrs: number[] = [];
    /** Register-map I2C slaves served synchronously from an engine
     *  register-file shadow (refreshed per tick via regfile_update). */
    private regfileSlaves: Array<{ addr: number; inst: any }> = [];
    private bridgeStats = { i2cWrites: 0, i2cReadBytes: 0, i2cTxns: 0, spiBytes: 0, spiTxns: 0, gpioEdges: 0, adcSets: 0, touchSets: 0, pcmFrames: 0, i2sFrames: 0 };
    /** Samples already published from the cumulative I2S TX snapshot. */
    private i2sFed = 0;
    /** Opt-in unified-gateway frame relay (never allocated when disabled). */
    private netLink: GatewayLink | null = null;
    private netRx: Uint8Array[] = [];
    private netUp = false;
    private netIp = '';
    private netRoom = '';
    private netGatewayUrl = '';
    private netFramesOut = 0;
    private netFramesIn = 0;

    /** Opt-in virtual BLE: install only when board attrs or compiled ELF ask for it. */
    private firmwareElfBase64 = '';
    private bleEnabled = false;
    private bleElfRc = -1;
    private bleNearbyRc = -1;
    private bleForwardRc = -1;
    private bleForwardState = 0;
    private bleConnectCmd = '';
    private bleConnectRc = -1;
    private bleLines: string[] = [];
    private bleConnectedLogged = false;
    /** Opt-in H4 relay. One binary WebSocket frame is one complete H4 packet,
     *  the same contract as the clone's `ble-hci-relay` worker op. Owned by the
     *  runner so both single-worker and board-worker boards use one path. */
    private bleRelay: WebSocket | null = null;
    private bleRelayUrl = '';
    private bleRelayState = 'off';
    private bleHciTxCount = 0;
    private bleHciRxCount = 0;
    private bleHciRxRejects = 0;
    /** H4 packets produced before the relay socket opens (boot is fast on C6). */
    private bleRelayQueue: Uint8Array[] = [];
    private bleRelayFrameLogs = 0;
    /** Parent/worker tap for H4 packets, used by the message router to publish
     *  `BLE_HCI_TX` to the page. Never installed for other boards. */
    private bleHciTxHook: ((data: ArrayBuffer) => void) | null = null;

    /** Opt-in Thread (802.15.4) relay to the gateway thread room. Only the bare
     *  C6 exports radio154; other chips never allocate it. Wire format per binary
     *  message: [channel u8][rssi i8][PSDU without FCS] (gateway forwards verbatim). */
    private threadWs: WebSocket | null = null;
    private threadEnabled = false;
    private threadUp = false;
    private threadUrl = '';
    private threadRoom = '';
    private threadOut = 0;
    private threadIn = 0;
    private threadRejects = 0;
    private threadQueue: Uint8Array[] = [];
    private threadRx: { ch: number; rssi: number; frame: Uint8Array }[] = [];
    /** Frame-pending telemetry for explicit `threadSetPending` calls only. */
    private threadPendingSet = 0;
    private threadPendingClear = 0;
    private threadPendingRejects = 0;
    private threadPendingLastRc = -1;
    private threadPendingLastAddr: number | null = null;
    private threadPendingLastPending: boolean | null = null;
    private threadPendingApplied = false;
    /** Text claim token sent for guest-AP (`wifiSta`) mode, '' when not sent. */
    private netApClaimToken = '';

    /** Opt-in CAN (TWAI) relay to the gateway CAN room. Wire format per binary
     *  message: [ctrl u8][id u32le][flags u8][len u8][data]; see
     *  buildCanWireFrame/parseCanWireFrame. Allocated only when `can:1` (or an
     *  explicit canGatewayUrl) is set and the engine exports the CAN ABI. */
    private canWs: WebSocket | null = null;
    private canEnabled = false;
    private canUp = false;
    private canUrl = '';
    private canRoom = '';
    private canCtrlDefault = 0;
    private canFramesOut = 0;
    private canFramesIn = 0;
    private canRejects = 0;
    private canLast: string | null = null;
    private canQueue: Uint8Array[] = [];
    private canRx: CanWireFrame[] = [];
    private canPublishAt = 0;
    /** Built-in virtual CAN peer (board attr `canPeer:1`): guest TX is
     *  surfaced on the serial tap as HOST_TWAI_TX lines and one standard
     *  peer frame (0x123 DEADBEEF) is injected every second when due. */
    private canPeerEnabled = false;
    private canPeerNextAt = 0;
    private canPeerInjects = 0;

    /** Opt-in Wi-Fi Enterprise RADIUS EAP relay. Guest->gateway frames are raw
     *  EAP packets; gateway->runner plain frames are raw EAP, except the
     *  [0x01][key] PMK-delivery frame (see parseRadiusGatewayFrame). */
    private radiusWs: WebSocket | null = null;
    private radiusEnabled = false;
    private radiusUp = false;
    private radiusUrl = '';
    private radiusRoom = '';
    private radiusEnableRc = -1;
    private radiusEapOut = 0;
    private radiusEapIn = 0;
    private radiusPmkIn = 0;
    private radiusRejects = 0;
    private radiusLast: string | null = null;
    private radiusQueue: Uint8Array[] = [];
    private radiusRx: Array<{ kind: 'pmk'; key: Uint8Array } | { kind: 'eap'; data: Uint8Array }> = [];
    private radiusPublishAt = 0;

    /** Opt-in USB page-host (S3-class USB-OTG). One request in flight; the
     *  enumeration state machine advances one step per pumpUsb tick. */
    private usbEnabled = false;
    private usbAttached = false;
    private usbAttachRc = -1;
    private usbState = 'off';
    private usbPending: string | null = null;
    private usbPendingSinceMs = 0;
    private usbStartedMs = 0;
    private usbReadyAtMs = 0;
    private usbPortStatus = 0xffffffff;
    private usbVid: number | null = null;
    private usbPid: number | null = null;
    private usbMps0 = 64;
    private usbConfigValue = 0;
    private usbEnumerated = false;
    private usbCdcCommIface: number | null = null;
    private usbCdcInEp: { addr: number; mps: number } | null = null;
    private usbCdcOutEp: { addr: number; mps: number } | null = null;
    private usbEchoText = '';
    private usbEchoSent = false;
    private usbControl = 0;
    private usbBulkOut = 0;
    private usbBulkIn = 0;
    private usbBulkInBytes = 0;
    private usbRejects = 0;
    private usbLast: string | null = null;
    private usbLines: string[] = [];
    private usbScriptLines = 0;
    private usbCdcLogCount = 0;
    private usbPublishAt = 0;

    /** Opt-in virtual BLE controller. Needs a symbol-only ELF whose hook
     *  addresses match the firmware image; a different build would install
     *  hooks at wrong addresses, so the URL is explicit board config. */
    private async startBle(): Promise<void> {
        const w = this.w;
        if (!w || !this.emu || typeof w.esp32sim_ble_virtual !== 'function') return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        const url = String(attrs.bleElfUrl || '').trim();
        let elf: Uint8Array | null = null;
        if (url) {
            let res: Response;
            try { res = await fetch(url); } catch (e) { console.warn('[Esp32ScRunner] BLE ELF fetch failed', String(e)); return; }
            if (!res.ok) { console.warn('[Esp32ScRunner] BLE ELF HTTP', res.status); return; }
            elf = new Uint8Array(await res.arrayBuffer());
        } else if (this.firmwareElfBase64) {
            try { elf = b64ToU8(this.firmwareElfBase64); } catch { return; }
        }
        if (!elf || !elf.length) return;
        this.bleElfRc = this.withBytes(elf, (p, n) => Number(w.esp32sim_ble_virtual(this.emu, p, n)) || 0) ?? -1;
        if (this.bleElfRc !== 0) {
            if (url) console.warn('[Esp32ScRunner] BLE ELF rejected', this.bleElfRc, this.logs.slice(-3));
            return;
        }
        this.bleEnabled = true;
        const nearby = String(attrs.bleNearby || '').trim();
        if (nearby && typeof w.esp32sim_ble_nearby === 'function') {
            this.bleNearbyRc = this.withText(nearby, (p, n) => Number(w.esp32sim_ble_nearby(this.emu, p, n)) || 0) ?? -1;
        }
        const rawBle = String(attrs.ble ?? '').trim().toLowerCase();
        const wantH4 = rawBle === 'virtual' || rawBle === 'virtual-worker' || rawBle === 'hci' || rawBle === '1' || rawBle === 'true' || rawBle === 'on';
        this.bleConnectCmd = String(attrs.bleConnect || '').trim();
        const relay = String(attrs.bleHciRelayUrl || '').trim();
        // HCI forwarding replaces the controller, and the built-in peer never
        // connects while forwarding (owner Session design). A bleConnect
        // board asks for that peer, so it defaults to forwarding off; hub
        // boards (no bleConnect) keep the forward default, and an explicit
        // bleForwardMode always wins.
        this.bleForwardState = Math.max(0, Math.min(2, Number(attrs.bleForwardMode ?? (wantH4 && !this.bleConnectCmd ? 2 : 0)) || 0));
        if (this.bleForwardState && typeof w.esp32sim_ble_forward_mode === 'function') {
            this.bleForwardRc = Number(w.esp32sim_ble_forward_mode(this.emu, this.bleForwardState)) || 0;
        }
        if (this.bleForwardState && relay) this.bleHciRelay(relay);
        this.publishBleState();
    }

    /** Worker op `ble-forward`: opt in/out of page-side H4 forwarding before boot.
     *  0 off, 1 external-only, 2 Bluedroid compatibility (same ABI as the clone). */
    public bleForward(mode: number): number {
        const w = this.w, m = Math.max(0, Math.min(2, Number(mode) || 0));
        if (!w || !this.emu || typeof w.esp32sim_ble_forward_mode !== 'function') return 1;
        const rc = Number(w.esp32sim_ble_forward_mode(this.emu, m)) || 0;
        if (rc === 0) this.bleForwardState = m;
        this.publishBleState();
        return rc;
    }

    /** Worker op `ble-hci-rx`: one complete H4 packet from the page controller. */
    public bleHciRx(data: ArrayBuffer | Uint8Array | number[]): number {
        const w = this.w;
        if (!w || !this.emu || !this.bleForwardState || typeof w.esp32sim_ble_hci_rx_push !== 'function') return 1;
        const bytes = data instanceof Uint8Array ? data
            : data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
        if (!bytes.length || bytes.length > 1024) { this.bleHciRxRejects++; return 1; }
        const rc = this.withBytes(bytes, (p, n) => Number(w.esp32sim_ble_hci_rx_push(this.emu, p, n)) || 0) ?? 1;
        if (rc !== 0 && this.bleHciRxRejects < 3) {
            console.warn('[Esp32ScRunner] BLE H4 push rejected', JSON.stringify({ rc, len: bytes.length, forward: this.bleForwardState }));
        }
        if (rc === 0) {
            this.bleHciRxCount++;
            if (this.bleHciRxCount === 1) {
                console.log('[Esp32ScRunner] BLE H4 host truth', JSON.stringify({
                    chip: this.chip, dir: 'relay-to-guest', hex: Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join(''),
                    tx: this.bleHciTxCount, rx: this.bleHciRxCount, relay: this.bleRelayState,
                }));
            }
            this.publishBleState();
        } else this.bleHciRxRejects++;
        return rc;
    }

    /** Worker op `ble-hci-relay`: a ws:// endpoint that speaks one H4 packet per
     *  binary frame (Bumble's ws-server transport). An empty url disconnects. */
    public bleHciRelay(url: string): void {
        const target = String(url || '').trim();
        if (this.bleRelay) {
            const old = this.bleRelay;
            this.bleRelay = null;
            try { old.close(); } catch { /* ignore */ }
        }
        this.bleRelayUrl = target;
        if (!target) { this.bleRelayState = 'closed'; this.publishBleState(); return; }
        if (typeof WebSocket === 'undefined') { this.bleRelayState = 'unsupported'; return; }
        try {
            const ws = new WebSocket(target);
            ws.binaryType = 'arraybuffer';
            this.bleRelay = ws;
            this.bleRelayState = 'connecting';
            ws.onopen = () => {
                if (this.bleRelay !== ws) return;
                this.bleRelayState = 'open';
                const queued = this.bleRelayQueue.splice(0);
                for (const bytes of queued) { try { ws.send(bytes.buffer); } catch { /* ignore */ } }
                console.log('[Esp32ScRunner] BLE H4 relay', JSON.stringify({ url: target, queued: queued.length }));
                this.publishBleState();
            };
            ws.onclose = () => { if (this.bleRelay === ws) { this.bleRelay = null; this.bleRelayState = 'closed'; } this.publishBleState(); };
            ws.onerror = () => { if (this.bleRelay === ws) this.bleRelayState = 'error'; this.publishBleState(); };
            ws.onmessage = (e) => {
                // Bumble's ws-server sends binary frames. Workers normally
                // deliver ArrayBuffer because binaryType is set on open, but
                // accept a Blob too (some browser builds hand one over).
                try {
                    const d: any = e.data;
                    if (this.bleRelayFrameLogs < 3) {
                        this.bleRelayFrameLogs++;
                        console.log('[Esp32ScRunner] BLE relay frame', JSON.stringify({
                            kind: d?.constructor?.name || typeof d, byteLength: d?.byteLength ?? -1,
                        }));
                    }
                    if (d instanceof ArrayBuffer || d instanceof Uint8Array) this.bleHciRx(d);
                    else if (d && typeof d.arrayBuffer === 'function') {
                        void d.arrayBuffer().then((buf: ArrayBuffer) => this.bleHciRx(buf)).catch(() => { /* ignore */ });
                    }
                } catch (err) { console.warn('[Esp32ScRunner] BLE relay frame error', String(err)); }
            };
        } catch (e) {
            this.bleRelay = null;
            this.bleRelayState = 'error';
            console.warn('[Esp32ScRunner] BLE HCI relay failed', String(e));
        }
        this.publishBleState();
    }

    /** Drain complete H4 packets from the engine to the relay and the worker tap.
     *  Called only while forwarding is on, so a stock run pays no ABI call. */
    private pumpBleHci(): void {
        const w = this.w;
        if (!w || !this.emu || !this.bleForwardState || typeof w.esp32sim_ble_hci_take !== 'function') return;
        try {
            const n = Number(w.esp32sim_ble_hci_take(this.emu)) || 0;
            for (let i = 0; i < n; i++) {
                const p = Number(w.esp32sim_ble_hci_ptr(this.emu, i)) || 0;
                const len = Number(w.esp32sim_ble_hci_len(this.emu, i)) || 0;
                if (!p || !len || len > 1024) continue;
                const bytes = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice();
                const buf = bytes.buffer as ArrayBuffer;
                this.bleHciTxCount++;
                if (this.bleHciTxCount === 1) {
                    console.log('[Esp32ScRunner] BLE H4 host truth', JSON.stringify({
                        chip: this.chip, dir: 'guest-to-relay', hex: Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join(''),
                        tx: this.bleHciTxCount, rx: this.bleHciRxCount, relay: this.bleRelayState,
                    }));
                }
                if (this.bleRelay && this.bleRelay.readyState === 1) {
                    try { this.bleRelay.send(buf); } catch { /* send never breaks the tick */ }
                } else if (this.bleRelay && this.bleRelayQueue.length < 64) {
                    // Socket still connecting: keep the earliest H4 commands.
                    this.bleRelayQueue.push(bytes);
                }
                if (this.bleHciTxHook) {
                    try { this.bleHciTxHook(buf.slice(0)); } catch { /* tap never breaks the tick */ }
                }
            }
        } catch { /* H4 tap never breaks the tick */ }
    }

    /** Host truth from the built-in controller, published with the board state. */
    private publishBleState(): void {
        const state = { ble: {
            enabled: this.bleEnabled, elfRc: this.bleElfRc, nearbyRc: this.bleNearbyRc,
            forward: this.bleForwardState, forwardRc: this.bleForwardRc,
            connect: this.bleConnectCmd, connectRc: this.bleConnectRc,
            relay: this.bleRelayState, relayUrl: this.bleRelayUrl,
            hciTx: this.bleHciTxCount, hciRx: this.bleHciRxCount, hciRejects: this.bleHciRxRejects,
            lines: this.bleLines.slice(-12),
        } };
        try { (this.instances.get(this.boardId) as any)?.setState?.(state); } catch { /* telemetry never breaks the sim */ }
    }

    /** Opt-in Thread relay: same room discipline as the network gateway, on the
     *  gateway's thread endpoint. Derived from the network URL when no explicit
     *  threadGatewayUrl attr is given. No exports = silently off (non-C6 chips). */
    private startThread(): void {
        const w = this.w;
        if (!w || !this.emu || this.threadWs || this.threadEnabled) return;
        if (typeof w.esp32sim_radio154_take !== 'function'
            || typeof w.esp32sim_radio154_receive_ch !== 'function') return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        const explicit = String(attrs.threadGatewayUrl || '').trim();
        const optIn = String(attrs.thread ?? attrs.threadEnabled ?? '') === '1' || !!explicit;
        if (!optIn) return;
        let url = explicit;
        if (!url) {
            const netUrl = resolveGatewayUrl(attrs.gatewayUrl, String(attrs.privateGateway ?? '') === 'true', this.netGatewayUrl);
            url = netUrl.includes('/api/network-gateway')
                ? netUrl.replace('/api/network-gateway', '/api/thread-gateway')
                : 'ws://127.0.0.1:5099/api/thread-gateway';
        }
        // Distinct per-board MAC (the listen address peers filter on); idempotent
        // with startGateway's own apply when both relays run.
        if (typeof w.esp32sim_set_mac === 'function') {
            const macStr = String(attrs.macAddress || '').trim();
            const parsed = macStr.split(':').map((x) => parseInt(x, 16)).filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
            if (parsed.length === 6) { const mac = new Uint8Array(parsed); this.withBytes(mac, (p, n) => w.esp32sim_set_mac(this.emu, p, n)); }
        }
        this.threadRoom = String(attrs.room || attrs.sessionId || '').trim() || this.netRoom || String(this.boardId || 'esp32sc');
        this.threadUrl = url + '?sessionId=' + encodeURIComponent(this.threadRoom);
        this.threadEnabled = true;
        if (typeof WebSocket !== 'undefined') try {
            const ws = new WebSocket(this.threadUrl);
            ws.binaryType = 'arraybuffer';
            this.threadWs = ws;
            ws.onopen = () => {
                if (this.threadWs !== ws) return;
                this.threadUp = true;
                const queued = this.threadQueue.splice(0);
                for (const f of queued) { try { ws.send(f.buffer as ArrayBuffer); } catch { /* ignore */ } }
                console.log('[Esp32ScRunner] thread relay', JSON.stringify({ url: this.threadUrl, queued: queued.length }));
            };
            ws.onclose = () => { if (this.threadWs === ws) { this.threadWs = null; this.threadUp = false; } };
            ws.onerror = () => { if (this.threadWs === ws) this.threadUp = false; };
            ws.onmessage = (e) => {
                try {
                    const d: any = e.data;
                    const buf = d instanceof Uint8Array ? d.buffer : d;
                    if (!(buf instanceof ArrayBuffer)) return;
                    const msg = new Uint8Array(buf);
                    if (msg.length < 5) return;
                    if (this.threadRx.length >= 64) this.threadRx.shift();
                    this.threadRx.push({ ch: msg[0], rssi: msg[1] < 128 ? msg[1] : msg[1] - 256, frame: msg.slice(2) });
                } catch { /* ingress never breaks the sim */ }
            };
        } catch (e) {
            this.threadWs = null;
            console.warn('[Esp32ScRunner] thread relay failed', String(e));
        }
        // Frame-pending is engine state, not a wire message: apply the
        // `threadPending` attr once here (after socket setup, before boot).
        // Unset/empty = zero ABI calls, exactly the previous behaviour.
        this.applyThreadPendingAttr(attrs);
    }

    /** Apply board attr `threadPending` once: each listed short address has
     *  data pending at boot (`threadSetPending(addr, true)`). */
    private applyThreadPendingAttr(attrs: any): void {
        if (this.threadPendingApplied) return;
        this.threadPendingApplied = true;
        for (const addr of parseThreadPendingAttr(attrs?.threadPending)) {
            this.threadSetPending(addr, true);
        }
    }

    /** Record that a short-addressed Thread peer does (`pending=true`) or no
     *  longer (`pending=false`) has data pending, via
     *  `esp32sim_radio154_set_pending` (C6 only): the frame-pending bit of
     *  the synthesised enhanced ACK. Explicit calls only — `pumpThread`
     *  never calls this per frame. Mirrors the ABI rc order (bad args
     *  outrank no-radio): returns 2 for a non-integer/out-of-range address
     *  or a non-boolean `pending`, 1 when there is no radio (non-C6 chip,
     *  no emulator/export yet), otherwise the ABI rc (0 recorded).
     *  Counters/last result are published on the thread telemetry object. */
    public threadSetPending(shortAddr: number, pending: boolean): number {
        const addr = Number(shortAddr);
        const validAddr = Number.isInteger(addr) && addr >= 0 && addr <= 0xffff;
        const validPending = pending === true || pending === false;
        if (!validAddr || !validPending) {
            this.threadPendingLastRc = 2;
            this.threadPendingRejects++;
            if (Number.isFinite(addr)) this.threadPendingLastAddr = addr;
            if (validPending) this.threadPendingLastPending = pending;
            this.publishThreadState();
            return 2;
        }
        const w = this.w;
        if (this.chip !== 'esp32c6' || !w || !this.emu
            || typeof w.esp32sim_radio154_set_pending !== 'function') {
            this.threadPendingLastRc = 1;
            this.threadPendingRejects++;
            this.threadPendingLastAddr = addr;
            this.threadPendingLastPending = pending;
            this.publishThreadState();
            return 1;
        }
        let rc = 1;
        try {
            rc = Number(w.esp32sim_radio154_set_pending(this.emu, addr, pending ? 1 : 0));
            if (!Number.isFinite(rc)) rc = 1;
        } catch { rc = 1; }
        this.threadPendingLastRc = rc;
        this.threadPendingLastAddr = addr;
        this.threadPendingLastPending = pending;
        if (rc === 0) {
            if (pending) this.threadPendingSet++; else this.threadPendingClear++;
        } else {
            this.threadPendingRejects++;
        }
        this.publishThreadState();
        return rc;
    }

    /** Thread state + frame-pending counters, published like BLE state. */
    private publishThreadState(): void {
        const state = { thread: {
            enabled: this.threadEnabled, up: this.threadUp,
            url: this.threadUrl, room: this.threadRoom,
            framesOut: this.threadOut, framesIn: this.threadIn, rejects: this.threadRejects,
            pendingSet: this.threadPendingSet, pendingClear: this.threadPendingClear,
            pendingRejects: this.threadPendingRejects,
            pendingLastRc: this.threadPendingLastRc,
            pendingLastAddr: this.threadPendingLastAddr,
            pendingLastPending: this.threadPendingLastPending,
        } };
        try { (this.instances.get(this.boardId) as any)?.setState?.(state); } catch { /* telemetry never breaks the sim */ }
    }

    /** Drain guest 802.15.4 TX (and hardware ACKs) to the thread room; inject
     *  queued peer frames (≤8 per tick). Runs only when Thread was opted in.
     *  Never calls `esp32sim_radio154_set_pending` per frame — frame-pending
     *  changes only via explicit `threadSetPending` / `threadPending` calls. */
    private pumpThread(): void {
        const w = this.w;
        if (!w || !this.emu || !this.threadEnabled) return;
        try {
            const n = Number(w.esp32sim_radio154_take?.(this.emu)) || 0;
            const hasChan = typeof w.esp32sim_radio154_chan === 'function';
            for (let i = 0; i < Math.min(n, 64); i++) {
                const p = Number(w.esp32sim_radio154_ptr?.(this.emu, i)) || 0;
                const len = Number(w.esp32sim_radio154_len?.(this.emu, i)) || 0;
                if (!p || len < 3 || len > 125) continue;
                const psdu = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice();
                const ch = hasChan ? (Number(w.esp32sim_radio154_chan(this.emu, i)) || 0) : 0;
                const msg = new Uint8Array(2 + len);
                msg[0] = ch & 0xff; msg[1] = 0xbf; // rssi -65 dBm placeholder for guest TX
                msg.set(psdu, 2);
                if (this.threadWs && this.threadWs.readyState === 1) {
                    try { this.threadWs.send(msg.buffer as ArrayBuffer); this.threadOut++; } catch { /* ignore */ }
                } else if (this.threadQueue.length < 256) {
                    this.threadQueue.push(msg);
                    this.threadOut++;
                }
            }
        } catch { /* thread tap never breaks the tick */ }
        try {
            for (let i = 0; i < 8 && this.threadRx.length > 0; i++) {
                const m = this.threadRx.shift();
                if (!m) break;
                const rc = this.withBytes(m.frame, (p, len) =>
                    Number(w.esp32sim_radio154_receive_ch(this.emu, p, len, m.rssi, 255, m.ch)));
                if (rc === 0) this.threadIn++; else this.threadRejects++;
            }
        } catch { /* inject never breaks the tick */ }
    }

    private stopThread(): void {
        try { this.threadWs?.close(); } catch { /* ignore */ }
        this.threadWs = null;
        this.threadEnabled = false;
        this.threadUp = false;
        this.threadQueue = [];
        this.threadRx = [];
    }

    // ---------------------------------------------------------------- CAN
    /** Opt-in CAN relay: same room discipline as Thread, on the gateway's
     *  /api/can-gateway endpoint. Derived from the network URL when no explicit
     *  canGatewayUrl attr is given. Board attr `canPeer:1` enables the local
     *  virtual peer instead of (or alongside) the socket. Neither attr =
     *  no socket, no ABI call. */
    private startCan(): void {
        const w = this.w;
        if (!w || !this.emu || this.canEnabled || this.canPeerEnabled) return;
        if (typeof w.esp32sim_can_take !== 'function'
            || typeof w.esp32sim_can_receive !== 'function') return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        const explicit = String(attrs.canGatewayUrl || '').trim();
        const gatewayWanted = truthyBoardAttr(attrs.can) || !!explicit;
        const peerWanted = truthyBoardAttr(attrs.canPeer);
        if (!gatewayWanted && !peerWanted) return;
        this.canCtrlDefault = parseCanCtrlAttr(attrs.canCtrl);
        if (peerWanted) {
            this.canPeerEnabled = true;
            this.canPeerNextAt = Date.now() + 250;
        }
        if (!gatewayWanted) {
            this.canLast = 'virtual-peer';
            this.publishCanState(true);
            return;
        }
        let url = explicit;
        if (!url) {
            const netUrl = resolveGatewayUrl(attrs.gatewayUrl, String(attrs.privateGateway ?? '') === 'true', this.netGatewayUrl);
            url = deriveSiblingGatewayUrl(netUrl, '/api/can-gateway') || 'ws://127.0.0.1:5099/api/can-gateway';
        }
        this.canRoom = String(attrs.room || attrs.sessionId || '').trim() || this.netRoom || String(this.boardId || 'esp32sc');
        this.canUrl = url + '?sessionId=' + encodeURIComponent(this.canRoom);
        this.canEnabled = true;
        this.canLast = 'connecting';
        if (typeof WebSocket !== 'undefined') try {
            const ws = new WebSocket(this.canUrl);
            ws.binaryType = 'arraybuffer';
            this.canWs = ws;
            ws.onopen = () => {
                if (this.canWs !== ws) return;
                this.canUp = true;
                this.canLast = 'open';
                const queued = this.canQueue.splice(0);
                for (const f of queued) { try { ws.send(f.buffer as ArrayBuffer); } catch { /* ignore */ } }
                console.log('[Esp32ScRunner] CAN relay', JSON.stringify({ url: this.canUrl, queued: queued.length }));
                this.publishCanState(true);
            };
            ws.onclose = () => { if (this.canWs === ws) { this.canWs = null; this.canUp = false; } this.canLast = 'closed'; this.publishCanState(true); };
            ws.onerror = () => { if (this.canWs === ws) this.canUp = false; this.canLast = 'error'; this.publishCanState(true); };
            ws.onmessage = (e) => {
                try {
                    const d: any = e.data;
                    const buf = d instanceof Uint8Array ? d.buffer : d;
                    if (!(buf instanceof ArrayBuffer)) return;
                    const msg = parseCanWireFrame(new Uint8Array(buf));
                    if (!msg) {
                        this.canRejects++;
                        this.canLast = `reject:bad-frame len=${(buf as ArrayBuffer).byteLength}`;
                        this.publishCanState();
                        return;
                    }
                    if (this.canRx.length >= 64) this.canRx.shift();
                    this.canRx.push(msg);
                } catch { /* ingress never breaks the sim */ }
            };
        } catch (e) {
            this.canWs = null;
            this.canLast = 'socket-error';
            console.warn('[Esp32ScRunner] CAN relay failed', String(e));
        }
        this.publishCanState(true);
    }

    private publishCanState(force = false): void {
        const now = Date.now();
        if (!force && now - this.canPublishAt < 500) return;
        this.canPublishAt = now;
        const state = { can: {
            enabled: this.canEnabled, up: this.canUp, url: this.canUrl, room: this.canRoom,
            ctrl: this.canCtrlDefault,
            framesOut: this.canFramesOut, framesIn: this.canFramesIn, rejects: this.canRejects,
            peerEnabled: this.canPeerEnabled, peerInjects: this.canPeerInjects,
            last: this.canLast,
        } };
        try { (this.instances.get(this.boardId) as any)?.setState?.(state); } catch { /* telemetry never breaks the sim */ }
    }

    /** Worker-op parity for `{op:'can'}`: inject one frame through
     *  esp32sim_can_receive and return the ABI rc (0 taken, 1 no controller,
     *  2 bad arguments, 3 not taken). `flags` wins over the boolean shorthand
     *  ext/rtr/fd/brs; `ctrl` defaults to the canCtrl attr (then 0). */
    public canInject(frame: { ctrl?: number; id: number; flags?: number; ext?: boolean; rtr?: boolean; fd?: boolean; brs?: boolean; data?: ArrayBuffer | Uint8Array | number[] }): number {
        const w = this.w;
        if (!w || !this.emu || typeof w.esp32sim_can_receive !== 'function') return 1;
        const data = frame?.data instanceof Uint8Array ? frame.data
            : frame?.data instanceof ArrayBuffer ? new Uint8Array(frame.data)
            : Array.isArray(frame?.data) ? Uint8Array.from(frame.data) : new Uint8Array(0);
        const flags = typeof frame?.flags === 'number' ? (frame.flags >>> 0)
            : canFlagsOf(frame);
        const ctrl = Number.isInteger(frame?.ctrl) ? Number(frame!.ctrl) : this.canCtrlDefault;
        const rtr = (flags & 2) !== 0;
        // Remote frames: the engine ignores data bytes but refuses a null
        // pointer with len > 0, so hand it a zero-filled buffer of the
        // requested length (the wire len semantics of parseCanWireFrame).
        const payload = rtr && data.length === 0 && frame?.flags !== undefined ? new Uint8Array(0) : data;
        const rc = this.withBytes(payload, (p, n) =>
            Number(w.esp32sim_can_receive(this.emu, ctrl, p, n, Number(frame?.id) >>> 0, flags))) ?? 1;
        if (rc === 0) {
            this.canFramesIn++;
            this.canLast = `rx ctrl=${ctrl} id=0x${(Number(frame?.id) >>> 0).toString(16)} flags=${flags} len=${payload.length}`;
        } else {
            this.canRejects++;
            this.canLast = `inject rc=${rc} ctrl=${ctrl} id=0x${(Number(frame?.id) >>> 0).toString(16)}`;
        }
        this.publishCanState();
        return rc;
    }

    /** Drain guest TWAI TX to the CAN room (gateway mode) and/or the serial
     *  tap (virtual-peer mode); inject queued gateway frames (≤8 per tick)
     *  and, in peer mode, one 0x123 peer frame per second when due. Wire
     *  format: see buildCanWireFrame. Runs only when CAN was opted in;
     *  copy bytes before the next can_take replaces the batch. */
    private pumpCan(): void {
        const w = this.w;
        if (!w || !this.emu || (!this.canEnabled && !this.canPeerEnabled)) return;
        try {
            const n = Number(w.esp32sim_can_take?.(this.emu)) || 0;
            for (let i = 0; i < Math.min(n, 64); i++) {
                const len = Number(w.esp32sim_can_len?.(this.emu, i)) || 0;
                const p = Number(w.esp32sim_can_ptr?.(this.emu, i)) || 0;
                if (len > 64 || (len > 0 && !p)) { this.canRejects++; continue; }
                const data = len > 0 ? new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice() : new Uint8Array(0);
                const ctrl = Number(w.esp32sim_can_ctrl?.(this.emu, i)) || 0;
                const id = Number(w.esp32sim_can_id?.(this.emu, i)) || 0;
                const flags = Number(w.esp32sim_can_flags?.(this.emu, i)) || 0;
                if (this.canPeerEnabled) {
                    // Host-observed TX rides the serial tap (txQueue), the
                    // esp32-emu runner's HOST_TWAI_TX contract: engine truth,
                    // never the guest's self-report.
                    const line = `HOST_TWAI_TX:id=${id}${(flags & 1) ? 'x' : ''},dlc=${len},b0=${len > 0 ? data[0] : -1}\n`;
                    for (let k = 0; k < line.length; k++) this.txQueue.push(line.charCodeAt(k) & 0xff);
                }
                if (this.canEnabled) {
                    const msg = buildCanWireFrame(ctrl, id, flags, data);
                    if (this.canWs && this.canWs.readyState === 1) {
                        try { this.canWs.send(msg.buffer as ArrayBuffer); } catch { /* ignore */ }
                    } else if (this.canQueue.length < 256) {
                        this.canQueue.push(msg);
                    } else {
                        this.canRejects++;
                        continue;
                    }
                }
                this.canFramesOut++;
                this.canLast = `tx ctrl=${ctrl} id=0x${id.toString(16)} flags=${flags} len=${len}`;
                if (this.canFramesOut === 1) {
                    console.log('[Esp32ScRunner] CAN host truth', JSON.stringify({ dir: 'guest-to-gateway', ctrl, id: `0x${id.toString(16)}`, flags, len, hex: Array.from(data).map((b) => b.toString(16).padStart(2, '0')).join('') }));
                }
            }
        } catch { /* CAN tap never breaks the tick */ }
        try {
            for (let i = 0; i < 8 && this.canRx.length > 0; i++) {
                const m = this.canRx.shift();
                if (!m) break;
                // Remote frames carry no data bytes on the wire; the engine
                // wants len = requested length with a readable pointer.
                const payload = (m.flags & 2) && m.data.length === 0 && m.len > 0 ? new Uint8Array(m.len) : m.data;
                const rc = this.withBytes(payload, (p, n) =>
                    Number(w.esp32sim_can_receive(this.emu, m.ctrl, p, n, m.id, m.flags))) ?? 1;
                if (rc === 0) {
                    this.canFramesIn++;
                    this.canLast = `rx ctrl=${m.ctrl} id=0x${m.id.toString(16)} flags=${m.flags} len=${m.len}`;
                } else {
                    this.canRejects++;
                    this.canLast = `inject rc=${rc} ctrl=${m.ctrl} id=0x${m.id.toString(16)}`;
                }
            }
        } catch { /* inject never breaks the tick */ }
        if (this.canPeerEnabled) {
            // Virtual peer: offer one standard frame (0x123 DEADBEEF, the
            // retired esp32-emu runner's frame) per second. Pre-install
            // offers return rc 3 (controller in reset / filtered) and are
            // simply retried next second; accepted offers land in the
            // guest RX FIFO like any bus frame.
            try {
                const now = Date.now();
                if (now >= this.canPeerNextAt) {
                    this.canPeerNextAt = now + 1000;
                    const rc = this.canInject({ ctrl: this.canCtrlDefault, id: 0x123, data: [0xde, 0xad, 0xbe, 0xef] });
                    if (rc === 0) this.canPeerInjects++;
                    this.canLast = `peer rx rc=${rc} id=0x123`;
                }
            } catch { /* peer inject never breaks the tick */ }
        }
        this.publishCanState();
    }

    private stopCan(): void {
        try { this.canWs?.close(); } catch { /* ignore */ }
        this.canWs = null;
        this.canEnabled = false;
        this.canUp = false;
        this.canQueue = [];
        this.canRx = [];
        this.canPeerEnabled = false;
        this.canPeerNextAt = 0;
    }

    // -------------------------------------------------------------- RADIUS
    /** Opt-in RADIUS EAP relay. Enables esp32sim_wifi_radius (needs the
     *  enterprise AP startGateway configured with wifiMode=wpa2-ent|wpa3-ent;
     *  without it the engine refuses and the relay stays off, rc on diag).
     *  Then opens the gateway /api/radius-gateway room. */
    private startRadius(): void {
        const w = this.w;
        if (!w || !this.emu || this.radiusWs || this.radiusEnabled) return;
        if (typeof w.esp32sim_wifi_radius !== 'function'
            || typeof w.esp32sim_wifi_radius_take !== 'function'
            || typeof w.esp32sim_wifi_radius_receive !== 'function'
            || typeof w.esp32sim_wifi_radius_pmk !== 'function') return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        const explicit = String(attrs.radiusGatewayUrl || '').trim();
        if (!truthyBoardAttr(attrs.wifiRadius) && !explicit) return;
        // enable=1 spec, exactly as the engine worker op {op:'wifi-radius'}.
        const rc = this.withText('enable=1', (p, n) => Number(w.esp32sim_wifi_radius(this.emu, p, n))) ?? 1;
        this.radiusEnableRc = Number(rc) || 0;
        if (this.radiusEnableRc !== 0) {
            this.radiusLast = `enable rc=${this.radiusEnableRc} (needs gateway AP with wifiMode=wpa2-ent|wpa3-ent)`;
            console.warn('[Esp32ScRunner] RADIUS relay not enabled', JSON.stringify({ rc: this.radiusEnableRc }));
            this.publishRadiusState(true);
            return;
        }
        let url = explicit;
        if (!url) {
            const netUrl = resolveGatewayUrl(attrs.gatewayUrl, String(attrs.privateGateway ?? '') === 'true', this.netGatewayUrl);
            url = deriveSiblingGatewayUrl(netUrl, '/api/radius-gateway') || 'ws://127.0.0.1:5099/api/radius-gateway';
        }
        this.radiusRoom = String(attrs.room || attrs.sessionId || '').trim() || this.netRoom || String(this.boardId || 'esp32sc');
        this.radiusUrl = url + '?sessionId=' + encodeURIComponent(this.radiusRoom);
        this.radiusEnabled = true;
        this.radiusLast = 'connecting';
        if (typeof WebSocket !== 'undefined') try {
            const ws = new WebSocket(this.radiusUrl);
            ws.binaryType = 'arraybuffer';
            this.radiusWs = ws;
            ws.onopen = () => {
                if (this.radiusWs !== ws) return;
                this.radiusUp = true;
                this.radiusLast = 'open';
                const queued = this.radiusQueue.splice(0);
                for (const f of queued) { try { ws.send(f.buffer as ArrayBuffer); } catch { /* ignore */ } }
                console.log('[Esp32ScRunner] RADIUS relay', JSON.stringify({ url: this.radiusUrl, queued: queued.length }));
                this.publishRadiusState(true);
            };
            ws.onclose = () => { if (this.radiusWs === ws) { this.radiusWs = null; this.radiusUp = false; } this.radiusLast = 'closed'; this.publishRadiusState(true); };
            ws.onerror = () => { if (this.radiusWs === ws) this.radiusUp = false; this.radiusLast = 'error'; this.publishRadiusState(true); };
            ws.onmessage = (e) => {
                try {
                    const d: any = e.data;
                    const buf = d instanceof Uint8Array ? d.buffer : d;
                    if (!(buf instanceof ArrayBuffer)) return;
                    const msg = parseRadiusGatewayFrame(new Uint8Array(buf));
                    if (!msg) {
                        this.radiusRejects++;
                        this.radiusLast = `reject:bad-frame len=${(buf as ArrayBuffer).byteLength}`;
                        this.publishRadiusState();
                        return;
                    }
                    if (this.radiusRx.length >= 64) this.radiusRx.shift();
                    this.radiusRx.push(msg);
                } catch { /* ingress never breaks the sim */ }
            };
        } catch (e) {
            this.radiusWs = null;
            this.radiusLast = 'socket-error';
            console.warn('[Esp32ScRunner] RADIUS relay failed', String(e));
        }
        this.publishRadiusState(true);
    }

    private publishRadiusState(force = false): void {
        const now = Date.now();
        if (!force && now - this.radiusPublishAt < 500) return;
        this.radiusPublishAt = now;
        const state = { radius: {
            enabled: this.radiusEnabled, up: this.radiusUp, url: this.radiusUrl, room: this.radiusRoom,
            enableRc: this.radiusEnableRc,
            eapOut: this.radiusEapOut, eapIn: this.radiusEapIn, pmkIn: this.radiusPmkIn,
            rejects: this.radiusRejects, last: this.radiusLast,
        } };
        try { (this.instances.get(this.boardId) as any)?.setState?.(state); } catch { /* telemetry never breaks the sim */ }
    }

    /** Worker-op parity for `{op:'wifi-radius-rx'}`: hand one complete EAP
     *  packet (4..2048 bytes) to the station. Returns the ABI rc (0/1). */
    public radiusReceive(data: ArrayBuffer | Uint8Array | number[]): number {
        const w = this.w;
        if (!w || !this.emu || typeof w.esp32sim_wifi_radius_receive !== 'function') return 1;
        const bytes = data instanceof Uint8Array ? data
            : data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data);
        const rc = this.withBytes(bytes, (p, n) => Number(w.esp32sim_wifi_radius_receive(this.emu, p, n))) ?? 1;
        if (rc === 0) { this.radiusEapIn++; this.radiusLast = `eap-rx len=${bytes.length}`; }
        else { this.radiusRejects++; this.radiusLast = `eap-rx rc=${rc} len=${bytes.length}`; }
        this.publishRadiusState();
        return rc;
    }

    /** Worker-op parity for `{op:'wifi-radius-pmk'}`: deliver the PMK (32
     *  bytes) or MSK (64 bytes, first 32 used). Returns the ABI rc (0/1). */
    public radiusPmk(key: ArrayBuffer | Uint8Array | number[]): number {
        const w = this.w;
        if (!w || !this.emu || typeof w.esp32sim_wifi_radius_pmk !== 'function') return 1;
        const bytes = key instanceof Uint8Array ? key
            : key instanceof ArrayBuffer ? new Uint8Array(key) : Uint8Array.from(key);
        const rc = this.withBytes(bytes, (p, n) => Number(w.esp32sim_wifi_radius_pmk(this.emu, p, n))) ?? 1;
        if (rc === 0) { this.radiusPmkIn++; this.radiusLast = `pmk len=${bytes.length}`; }
        else { this.radiusRejects++; this.radiusLast = `pmk rc=${rc} len=${bytes.length}`; }
        this.publishRadiusState();
        return rc;
    }

    /** Drain guest EAP packets to the RADIUS room; inject queued gateway
     *  answers (≤8 per tick; PMK frames via _radius_pmk, plain via _receive).
     *  Runs only when the relay was enabled. */
    private pumpRadius(): void {
        const w = this.w;
        if (!w || !this.emu || !this.radiusEnabled) return;
        try {
            const n = Number(w.esp32sim_wifi_radius_take?.(this.emu)) || 0;
            for (let i = 0; i < Math.min(n, 64); i++) {
                const len = Number(w.esp32sim_wifi_radius_len?.(this.emu, i)) || 0;
                const p = Number(w.esp32sim_wifi_radius_ptr?.(this.emu, i)) || 0;
                if (!p || len < 4 || len > 2048) { this.radiusRejects++; continue; }
                const pkt = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice();
                if (this.radiusWs && this.radiusWs.readyState === 1) {
                    try { this.radiusWs.send(pkt.buffer as ArrayBuffer); } catch { /* ignore */ }
                } else if (this.radiusQueue.length < 64) {
                    this.radiusQueue.push(pkt);
                } else {
                    this.radiusRejects++;
                    continue;
                }
                this.radiusEapOut++;
                this.radiusLast = `eap-tx len=${len}`;
                if (this.radiusEapOut === 1) {
                    console.log('[Esp32ScRunner] RADIUS host truth', JSON.stringify({ dir: 'guest-to-gateway', len, code: pkt[0], id: pkt[1] }));
                }
            }
        } catch { /* RADIUS tap never breaks the tick */ }
        try {
            for (let i = 0; i < 8 && this.radiusRx.length > 0; i++) {
                const m = this.radiusRx.shift();
                if (!m) break;
                if (m.kind === 'pmk') this.radiusPmk(m.key);
                else this.radiusReceive(m.data);
            }
        } catch { /* inject never breaks the tick */ }
        this.publishRadiusState();
    }

    private stopRadius(): void {
        try { this.radiusWs?.close(); } catch { /* ignore */ }
        this.radiusWs = null;
        this.radiusEnabled = false;
        this.radiusUp = false;
        this.radiusQueue = [];
        this.radiusRx = [];
    }

    // ----------------------------------------------------------------- USB
    /** Opt-in USB page-host. Attaches the virtual host (unpowered) before
     *  boot, like the native --usb-host cable; enumeration itself is driven
     *  after boot by pumpUsb from stepBudget. Chips without a USB-OTG port
     *  refuse the attach (rc 1) and report state 'unsupported'. */
    private startUsb(): void {
        const w = this.w;
        if (!w || !this.emu || this.usbEnabled) return;
        if (typeof w.esp32sim_usb_attach !== 'function'
            || typeof w.esp32sim_usb_port_op !== 'function'
            || typeof w.esp32sim_usb_take !== 'function') return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        if (!truthyBoardAttr(attrs.usb) && !truthyBoardAttr(attrs.usbEnabled)
            && !String(attrs.usbScriptUrl || '').trim()) return;
        this.usbEnabled = true;
        this.usbEchoText = String(attrs.usbEcho ?? '');
        this.usbAttachRc = Number(w.esp32sim_usb_attach(this.emu)) || 0;
        if (this.usbAttachRc === 1) {
            this.usbState = 'unsupported';
            this.usbLast = 'attach rc=1: no USB-OTG port on this chip';
            console.log('[Esp32ScRunner] USB host truth', JSON.stringify({ state: 'unsupported', attachRc: 1, chip: this.chip }));
            this.publishUsbState(true);
            return;
        }
        this.usbAttached = this.usbAttachRc === 0 || this.usbAttachRc === 3;
        this.usbState = this.usbAttached ? 'idle' : 'attach-failed';
        this.usbLast = `attach rc=${this.usbAttachRc}`;
        this.usbStartedMs = this.usbGuestMs();
        // Optional host script URL is fetched and counted only; interpreting
        // the native script.rs command file from the runner is future work
        // (see report). Enumeration below is built in regardless.
        const scriptUrl = String(attrs.usbScriptUrl || '').trim();
        if (scriptUrl && typeof fetch === 'function') {
            void fetch(scriptUrl).then(async (r) => {
                if (!r.ok) return;
                const text = await r.text();
                this.usbScriptLines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).length;
                this.usbLast = `usbScriptUrl lines=${this.usbScriptLines} (fetched, not interpreted)`;
                this.publishUsbState(true);
            }).catch(() => { /* script fetch never breaks boot */ });
        }
        this.publishUsbState(true);
    }

    private usbGuestMs(): number {
        try {
            const cycles = Number(this.w?.esp32sim_cycles?.(this.emu)) || 0;
            return cycles / (this.cfg.cpuHz / 1000);
        } catch { return 0; }
    }

    private publishUsbState(force = false): void {
        const now = Date.now();
        if (!force && now - this.usbPublishAt < 500) return;
        this.usbPublishAt = now;
        const hex4 = (v: number | null) => v == null ? null : `0x${v.toString(16).padStart(4, '0')}`;
        const state = { usb: {
            enabled: this.usbEnabled, attached: this.usbAttached, enumerated: this.usbEnumerated,
            state: this.usbState, attachRc: this.usbAttachRc,
            vid: this.usbVid, pid: this.usbPid, vidHex: hex4(this.usbVid), pidHex: hex4(this.usbPid),
            mps0: this.usbMps0, port: this.usbPortStatus, config: this.usbConfigValue,
            cdcCommIface: this.usbCdcCommIface, cdcInEp: this.usbCdcInEp, cdcOutEp: this.usbCdcOutEp,
            control: this.usbControl, bulkOut: this.usbBulkOut, bulkIn: this.usbBulkIn,
            bulkInBytes: this.usbBulkInBytes, rejects: this.usbRejects,
            echoSent: this.usbEchoSent, scriptLines: this.usbScriptLines,
            lines: this.usbLines.slice(-12), last: this.usbLast,
        } };
        try { (this.instances.get(this.boardId) as any)?.setState?.(state); } catch { /* telemetry never breaks the sim */ }
    }

    private usbFail(last: string): void {
        this.usbState = 'failed';
        this.usbLast = last;
        this.usbPending = null;
        console.warn('[Esp32ScRunner] USB host', JSON.stringify({ state: 'failed', last }));
        this.publishUsbState(true);
    }

    private usbSetupPacket(rt: number, req: number, value: number, index: number, len: number): Uint8Array {
        const b = new Uint8Array(8);
        b[0] = rt & 0xff; b[1] = req & 0xff;
        const dv = new DataView(b.buffer);
        dv.setUint16(2, value & 0xffff, true);
        dv.setUint16(4, index & 0xffff, true);
        dv.setUint16(6, len & 0xffff, true);
        return b;
    }

    private usbSubmitPortOp(op: number, kind: string): boolean {
        const w = this.w;
        const rc = Number(w.esp32sim_usb_port_op(this.emu, op)) || 0;
        if (rc !== 0) { this.usbRejects++; this.usbFail(`${kind} submit rc=${rc}`); return false; }
        this.usbPending = kind;
        this.usbPendingSinceMs = this.usbGuestMs();
        this.usbState = kind;
        return true;
    }

    private usbSubmitControl(setup: Uint8Array, data: Uint8Array, kind: string): boolean {
        const w = this.w;
        let rc = 1;
        this.withBytes(setup, (p, n) => {
            this.withBytes(data, (dp, dn) => { rc = Number(w.esp32sim_usb_submit_control(this.emu, p, dp, dn, this.usbMps0)) || 0; });
        });
        if (rc !== 0) { this.usbRejects++; this.usbFail(`${kind} submit rc=${rc}`); return false; }
        this.usbPending = kind;
        this.usbPendingSinceMs = this.usbGuestMs();
        this.usbState = kind;
        return true;
    }

    private usbSubmitBulkOut(epAddr: number, mps: number, data: Uint8Array): boolean {
        const w = this.w;
        let rc = 1;
        this.withBytes(data, (p, n) => { rc = Number(w.esp32sim_usb_submit_bulk_out(this.emu, epAddr & 0x0f, mps, p, n)) || 0; });
        if (rc !== 0) { this.usbRejects++; this.usbFail(`cdc-echo submit rc=${rc}`); return false; }
        this.usbBulkOut++;
        this.usbPending = 'cdc-echo';
        this.usbPendingSinceMs = this.usbGuestMs();
        this.usbState = 'cdc-echo';
        return true;
    }

    private usbSubmitBulkIn(): boolean {
        const w = this.w;
        if (!this.usbCdcInEp) return false;
        const mps = Math.max(8, this.usbCdcInEp.mps || 64);
        const rc = Number(w.esp32sim_usb_submit_bulk_in(this.emu, this.usbCdcInEp.addr & 0x0f, mps, Math.min(512, mps * 8))) || 0;
        if (rc !== 0) { this.usbRejects++; this.usbLast = `cdc-read submit rc=${rc}`; this.usbState = 'enumerated'; this.publishUsbState(); return false; }
        this.usbPending = 'cdc-read';
        this.usbPendingSinceMs = this.usbGuestMs();
        this.usbState = 'cdc-read';
        return true;
    }

    /** Advance the USB host state machine by one tick. Enumeration mirrors
     *  UsbHost::enumerate (esp_soc/src/usb_host.rs) and the CDC open mirrors
     *  the native script `cdc` command: VBUS on, wait connect, debounce,
     *  reset, GET_DESCRIPTOR device (64, then full at bMaxPacketSize0),
     *  SET_ADDRESS 1, configuration head+full, SET_CONFIGURATION,
     *  SET_LINE_CODING (115200 8N1) + SET_CONTROL_LINE_STATE (DTR|RTS),
     *  optional usbEcho bulk OUT, then looping CDC bulk IN. One request is
     *  in flight at a time; bus time passes only while the guest runs, so a
     *  completion is collected on a later tick via esp32sim_usb_take. */
    private pumpUsb(): void {
        const w = this.w;
        if (!w || !this.emu || !this.usbEnabled || !this.usbAttached) return;
        const guestMs = this.usbGuestMs();
        if (this.usbPending) {
            let taken = 0;
            try { taken = Number(w.esp32sim_usb_take?.(this.emu)) || 0; } catch { taken = 0; }
            if (!taken) {
                // CDC bulk IN legitimately stays pending until the guest
                // sends; everything else gets a generous deadline (there is
                // no cancel export, so a stuck request ends enumeration).
                const slow = this.usbPending !== 'cdc-read' && guestMs - this.usbPendingSinceMs > 10000;
                if (slow) this.usbFail(`${this.usbPending} timeout`);
                return;
            }
            const kind = this.usbPending;
            this.usbPending = null;
            let outcome = 0, packets = 0, naks = 0, data = new Uint8Array(0);
            try {
                outcome = Number(w.esp32sim_usb_outcome?.(this.emu)) || 0;
                packets = Number(w.esp32sim_usb_packets?.(this.emu)) || 0;
                naks = Number(w.esp32sim_usb_naks?.(this.emu)) || 0;
                const len = Number(w.esp32sim_usb_len?.(this.emu)) || 0;
                const p = Number(w.esp32sim_usb_ptr?.(this.emu)) || 0;
                if (p && len > 0) data = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice();
            } catch { /* completion read never breaks the tick */ }
            this.usbLast = `${kind} outcome=${outcome} packets=${packets} naks=${naks} bytes=${data.length}`;
            if (kind.startsWith('get-') || kind.startsWith('set-') || kind.startsWith('cdc-line') || kind.startsWith('cdc-dtr')) this.usbControl++;
            this.usbHandleCompletion(kind, outcome, data);
            return;
        }
        if (this.usbState === 'failed' || this.usbState === 'unsupported' || this.usbState === 'attach-failed') return;
        if (!this.usbEnumerated && guestMs - this.usbStartedMs > 30000) {
            this.usbFail(`enumerate timeout at ${this.usbState}`);
            return;
        }
        if (guestMs < this.usbReadyAtMs) return;
        switch (this.usbState) {
            case 'idle':
                this.usbSubmitPortOp(0, 'vbus');
                return;
            case 'vbus':
                // Completion consumed above only when pending was 'vbus';
                // reaching here with no pending means it finished.
                this.usbState = 'wait-connect';
                this.usbReadyAtMs = guestMs + 2000;
                return;
            case 'wait-connect': {
                let port = 0xffffffff;
                try { port = Number(w.esp32sim_usb_port?.(this.emu)) || 0; } catch { /* ignore */ }
                this.usbPortStatus = port >>> 0;
                if ((port & 2) !== 0) {
                    this.usbState = 'debounce';
                    this.usbReadyAtMs = guestMs + 100; // TATTDB debounce
                } else if (guestMs >= this.usbReadyAtMs) {
                    this.usbFail('timeout waiting for device connect (port bit 1)');
                }
                return;
            }
            case 'debounce':
                this.usbSubmitPortOp(2, 'reset');
                return;
            case 'reset':
                this.usbState = 'get-dev-64';
                this.usbReadyAtMs = guestMs + 10; // TRSTRCY recovery
                return;
            case 'get-dev-64':
                this.usbSubmitControl(this.usbSetupPacket(0x80, 6, 0x0100, 0, 64), new Uint8Array(0), 'get-dev-64');
                return;
            case 'get-dev':
                this.usbSubmitControl(this.usbSetupPacket(0x80, 6, 0x0100, 0, 18), new Uint8Array(0), 'get-dev');
                return;
            case 'set-address':
                this.usbSubmitControl(this.usbSetupPacket(0x00, 5, 1, 0, 0), new Uint8Array(0), 'set-address');
                return;
            case 'get-cfg-head':
                this.usbSubmitControl(this.usbSetupPacket(0x80, 6, 0x0200, 0, 9), new Uint8Array(0), 'get-cfg-head');
                return;
            case 'get-cfg':
                this.usbSubmitControl(this.usbSetupPacket(0x80, 6, 0x0200, 0, this.usbCfgTotal || 9), new Uint8Array(0), 'get-cfg');
                return;
            case 'set-config':
                this.usbSubmitControl(this.usbSetupPacket(0x00, 9, this.usbConfigValue, 0, 0), new Uint8Array(0), 'set-config');
                return;
            case 'cdc-line':
                this.usbSubmitControl(this.usbSetupPacket(0x21, 0x20, 0, this.usbCdcCommIface || 0, 7),
                    Uint8Array.from([0x00, 0xc2, 0x01, 0x00, 0, 0, 8]), 'cdc-line-coding');
                return;
            case 'cdc-dtr':
                this.usbSubmitControl(this.usbSetupPacket(0x21, 0x22, 3, this.usbCdcCommIface || 0, 0), new Uint8Array(0), 'cdc-dtr');
                return;
            case 'cdc-echo':
                if (this.usbCdcOutEp && this.usbEchoText && !this.usbEchoSent) {
                    this.usbEchoSent = true;
                    this.usbSubmitBulkOut(this.usbCdcOutEp.addr, this.usbCdcOutEp.mps || 64,
                        new TextEncoder().encode(this.usbEchoText));
                } else if (this.usbCdcInEp) {
                    this.usbSubmitBulkIn();
                } else {
                    this.usbState = 'enumerated';
                }
                return;
            case 'cdc-read':
                this.usbSubmitBulkIn();
                return;
            default:
                return;
        }
    }

    private usbCfgTotal = 9;

    private usbHandleCompletion(kind: string, outcome: number, data: Uint8Array): void {
        const guestMs = this.usbGuestMs();
        if (kind === 'cdc-read') {
            if (outcome !== 0) {
                this.usbRejects++;
                this.usbLast = `cdc-read outcome=${outcome} (stopped reading)`;
                this.usbState = 'enumerated';
                this.publishUsbState(true);
                return;
            }
            this.usbBulkIn++;
            if (data.length) {
                this.usbBulkInBytes += data.length;
                const text = new TextDecoder().decode(data);
                if (this.usbLines.length < 64) this.usbLines.push(text);
                // Forward CDC-IN to the serial tap (txQueue) and a console
                // line, so a CDC-console guest is visible like UART output.
                // Cap console spam but keep serial forwarding unbounded.
                for (let i = 0; i < data.length; i++) this.txQueue.push(data[i]);
                if (this.usbCdcLogCount < 20) {
                    this.usbCdcLogCount++;
                    console.log('[Esp32ScRunner] USB CDC-IN', JSON.stringify({ text }));
                }
                this.usbLast = `cdc-read ${data.length}B`;
            }
            this.usbState = 'cdc-read'; // resubmitted next tick by pumpUsb
            this.publishUsbState();
            return;
        }
        if (outcome !== 0) {
            this.usbRejects++;
            this.usbFail(`${kind} outcome=${outcome}`);
            return;
        }
        switch (kind) {
            case 'vbus':
                this.usbState = 'wait-connect';
                this.usbReadyAtMs = guestMs + 2000;
                return;
            case 'reset': {
                let port = 0xffffffff;
                try { port = Number(this.w.esp32sim_usb_port?.(this.emu)) || 0; } catch { /* ignore */ }
                this.usbPortStatus = port >>> 0;
                this.usbMps0 = 64; // first-guess EP0 size at full speed, as hub_port_init
                this.usbState = 'get-dev-64';
                this.usbReadyAtMs = guestMs + 10;
                return;
            }
            case 'get-dev-64': {
                if (data.length < 8 || data[1] !== 1) { this.usbFail(`bad device descriptor (${data.length}B)`); return; }
                const mps0 = data[7];
                if (![8, 16, 32, 64].includes(mps0)) { this.usbFail(`invalid bMaxPacketSize0 ${mps0}`); return; }
                this.usbMps0 = mps0;
                if (data.length >= 18) {
                    const dv = new DataView(data.buffer, data.byteOffset);
                    this.usbVid = dv.getUint16(8, true);
                    this.usbPid = dv.getUint16(10, true);
                }
                this.usbState = 'get-dev';
                return;
            }
            case 'get-dev': {
                if (data.length < 18 || data[1] !== 1) { this.usbFail(`short device descriptor (${data.length}B)`); return; }
                const dv = new DataView(data.buffer, data.byteOffset);
                this.usbVid = dv.getUint16(8, true);
                this.usbPid = dv.getUint16(10, true);
                if ([8, 16, 32, 64].includes(data[7])) this.usbMps0 = data[7];
                this.usbState = 'set-address';
                return;
            }
            case 'set-address':
                this.usbState = 'get-cfg-head';
                this.usbReadyAtMs = guestMs + 2; // TDSETADDR
                return;
            case 'get-cfg-head': {
                if (data.length < 9 || data[1] !== 2) { this.usbFail('short configuration descriptor'); return; }
                const total = data[2] | (data[3] << 8);
                if (total < 9 || total > 16384) { this.usbFail(`implausible wTotalLength ${total}`); return; }
                this.usbCfgTotal = total;
                this.usbState = 'get-cfg';
                return;
            }
            case 'get-cfg': {
                if (data.length < 9 || data[1] !== 2) { this.usbFail('bad configuration descriptor'); return; }
                this.usbConfigValue = data[5];
                this.usbParseConfig(data);
                this.usbState = 'set-config';
                return;
            }
            case 'set-config':
                this.usbEnumerated = true;
                console.log('[Esp32ScRunner] USB host truth', JSON.stringify({
                    enumerated: true, state: 'enumerated',
                    vid: this.usbVid == null ? null : `0x${this.usbVid.toString(16).padStart(4, '0')}`,
                    pid: this.usbPid == null ? null : `0x${this.usbPid.toString(16).padStart(4, '0')}`,
                    mps0: this.usbMps0, config: this.usbConfigValue,
                    cdcCommIface: this.usbCdcCommIface, cdcInEp: this.usbCdcInEp, cdcOutEp: this.usbCdcOutEp,
                }));
                if (this.usbCdcCommIface != null && this.usbCdcInEp) this.usbState = 'cdc-line';
                else { this.usbState = 'enumerated'; this.usbLast = 'enumerated (no CDC data interface)'; }
                this.publishUsbState(true);
                return;
            case 'cdc-line-coding':
                this.usbState = 'cdc-dtr';
                return;
            case 'cdc-dtr':
                this.usbState = 'cdc-echo';
                return;
            case 'cdc-echo':
                this.usbState = 'cdc-read';
                return;
            default:
                return;
        }
    }

    /** Parse a full configuration descriptor blob: record the CDC-ACM comm
     *  interface (class 0x02) and the CDC data interface's (class 0x0a) bulk
     *  endpoints, mirroring the native script `cdc` lookup. */
    private usbParseConfig(data: Uint8Array): void {
        let ifaceClass = 0, ifaceSub = 0, ifaceNum = -1;
        for (let off = 0; off + 2 <= data.length;) {
            const len = data[off], kind = data[off + 1];
            if (len < 2 || off + len > data.length) break;
            if (kind === 4 && len >= 9) { // INTERFACE
                ifaceNum = data[off + 2]; ifaceClass = data[off + 5]; ifaceSub = data[off + 6];
                if (ifaceClass === 0x02 && ifaceSub === 0x02) this.usbCdcCommIface = ifaceNum;
                else if (ifaceClass === 0x02 && this.usbCdcCommIface == null) this.usbCdcCommIface = ifaceNum;
            } else if (kind === 5 && len >= 7 && ifaceClass === 0x0a) { // ENDPOINT on CDC data iface
                const addr = data[off + 2], attrs = data[off + 3];
                const mps = (data[off + 4] | (data[off + 5] << 8)) & 0x7ff;
                if ((attrs & 3) === 2 && (addr & 0x80) !== 0 && !this.usbCdcInEp) this.usbCdcInEp = { addr, mps };
                else if ((attrs & 3) === 2 && (addr & 0x80) === 0 && !this.usbCdcOutEp) this.usbCdcOutEp = { addr, mps };
            }
            off += len;
        }
    }

    private stopUsb(): void {
        try {
            if (this.usbAttached && this.w && this.emu && typeof this.w.esp32sim_usb_port_op === 'function') {
                this.w.esp32sim_usb_port_op(this.emu, 1); // VBUS off
            }
        } catch { /* ignore */ }
        this.usbAttached = false;
        this.usbEnabled = false;
        this.usbEnumerated = false;
        this.usbPending = null;
        this.usbState = 'off';
    }

    /** Opt-in frame-level link to the unified gateway (:5030).
     *  Board attrs `gateway:1` / `gatewayUrl` (or runner options) turn it on;
     *  absent attrs leave the engine's internal VirtualNet path untouched. */
    private startGateway(): void {
        const w = this.w;
        if (!w || !this.emu || this.netLink) return;
        const attrs: any = this.compAttrById.get(this.boardId) || {};
        const isPrivate = String(attrs.privateGateway ?? '') === 'true';
        const optIn = String(attrs.gateway ?? attrs.gatewayEnabled ?? '') === '1' || isPrivate;
        const url = resolveGatewayUrl(attrs.gatewayUrl, isPrivate, this.netGatewayUrl);
        if (!optIn && !String(attrs.gatewayUrl ?? '').trim() && !this.netGatewayUrl) return;
        const staSpec = String(attrs.wifiSta || '').trim();
        if (typeof w.esp32sim_ethernet_relay !== 'function'
            || typeof w.esp32sim_ethernet_take !== 'function'
            || typeof w.esp32sim_ethernet_ptr !== 'function'
            || typeof w.esp32sim_ethernet_len !== 'function'
            || typeof w.esp32sim_ethernet_receive !== 'function'
            || (staSpec ? typeof w.esp32sim_wifi_sta !== 'function' : typeof w.esp32sim_wifi !== 'function')) return;
        // Association still happens in the emulator: a virtual AP with the
        // gateway's SSID; DHCP/TCP come from the host behind the relay.
        if (typeof w.esp32sim_set_mac === 'function') {
            const macStr = String(attrs.macAddress || '').trim();
            const parsed = macStr.split(':').map((x) => parseInt(x, 16)).filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
            let mac: Uint8Array;
            if (parsed.length === 6) {
                mac = new Uint8Array(parsed);
            } else {
                let h = 2166136261 >>> 0;
                for (let i = 0; i < this.boardId.length; i++) {
                    h ^= this.boardId.charCodeAt(i);
                    h = Math.imul(h, 16777619) >>> 0;
                }
                mac = new Uint8Array([0x24, 0x6f, 0x28, (h >>> 16) & 0xff, (h >>> 8) & 0xff, h & 0xff]);
            }
            this.withBytes(mac, (p, n) => w.esp32sim_set_mac(this.emu, p, n));
        }
        if (staSpec) {
            // Guest's own AP: virtual station joins it over the air; the gateway
            // behind the relay stays DHCP client (firmware AP serves DHCP).
            if (this.withText(staSpec, (p, n) => w.esp32sim_wifi_sta(this.emu, p, n)) !== 0) {
                console.warn('[Esp32ScRunner] guest-AP station config refused', staSpec);
                return;
            }
        } else {
            const ssid = String(attrs.ssid || 'ESP-GUEST').trim() || 'ESP-GUEST';
            // Board attr wifiMode appends mode=... (e.g. wpa2-ent for the
            // RADIUS relay). Built-in AP branch only: the wifiSta spec above
            // has no mode= key in the engine and would be refused.
            const wifiMode = sanitizeWifiMode(attrs.wifiMode);
            if (String(attrs.wifiMode || '').trim() && !wifiMode) {
                console.warn('[Esp32ScRunner] ignoring unknown wifiMode attr', String(attrs.wifiMode));
            }
            const spec = `ssid=${ssid}` + (wifiMode ? `,mode=${wifiMode}` : '');
            if (this.withText(spec, (p, n) => w.esp32sim_wifi(this.emu, p, n)) !== 0) {
                console.warn('[Esp32ScRunner] gateway AP config refused', spec);
                return;
            }
        }
        if (w.esp32sim_ethernet_relay(this.emu, 1) !== 0) {
            console.warn('[Esp32ScRunner] ethernet relay unsupported by this chip; staying internal');
            return;
        }
        this.netRoom = String(attrs.room || attrs.sessionId || '').trim() || this.netRoom || String(this.boardId || 'esp32sc');
        const link = new GatewayLink(url || GATEWAY_DEFAULT_URL, this.netRoom, {
            onFrame: (frame: Uint8Array) => {
                // GatewayLink delivers a fresh Uint8Array; cap the ingress
                // queue so a stalled guest cannot grow memory without bound.
                if (this.netRx.length >= 64) this.netRx.shift();
                this.netRx.push(frame.slice());
            },
            onStatus: (s) => {
                this.netUp = !!s.up;
                if (s.ip) this.netIp = s.ip;
                console.log('[Esp32ScRunner] gateway status', JSON.stringify({ room: s.room, ip: s.ip, up: s.up }));
                const inst = this.instances.get(this.boardId) as any;
                try { inst?.setState?.({ netUp: this.netUp, netIp: this.netIp, netRoom: s.room, txBytes: s.txBytes || 0, rxBytes: s.rxBytes || 0 }); } catch { /* status never breaks the sim */ }
                try {
                    (self as any).postMessage?.({
                        type: 'NET_STATUS',
                        boardId: this.boardId,
                        status: {
                            up: this.netUp,
                            ip: this.netIp,
                            room: s.room || '',
                            txBytes: s.txBytes || 0,
                            rxBytes: s.rxBytes || 0,
                            txPackets: s.txPackets || 0,
                            rxPackets: s.rxPackets || 0,
                        },
                    });
                } catch { /* ignore */ }
            },
        });
        this.netLink = link;
        link.open();
        if (staSpec) {
            // Guest-AP claim: this board's firmware owns the AP address
            // (typically 192.168.4.1). Send the exact text token `AP_OWNER`
            // on the gateway socket (GatewayLink queues it pre-open, in
            // order); the unified gateway accepts that exact string
            // (hub.go, alongside `RESET`) and yields DHCP/VN before the
            // guest's first ARP. Its ARP-snoop claim remains the fallback
            // either way. Never sent without `wifiSta`.
            this.netApClaimToken = 'AP_OWNER';
            try { link.sendText('AP_OWNER'); } catch { /* claim never breaks boot */ }
        }
    }

    private netLastPublished = '';
    private publishNetStatus(): void {
        try {
            const st = this.netLink?.getStats();
            const txBytes = st?.txBytes || 0;
            const rxBytes = st?.rxBytes || 0;
            const key = `${this.netUp ? '1' : '0'}|${this.netIp}|${txBytes}|${rxBytes}`;
            if (key === this.netLastPublished) return;
            this.netLastPublished = key;
            const inst = this.instances.get(this.boardId) as any;
            try { inst?.setState?.({ netUp: this.netUp, netIp: this.netIp, netRoom: st?.room || this.netRoom, txBytes, rxBytes }); } catch { /* ignore */ }
            try {
                (self as any).postMessage?.({
                    type: 'NET_STATUS',
                    boardId: this.boardId,
                    status: {
                        up: this.netUp,
                        ip: this.netIp,
                        room: st?.room || this.netRoom || '',
                        txBytes,
                        rxBytes,
                        txPackets: st?.txPackets || 0,
                        rxPackets: st?.rxPackets || 0,
                    },
                });
            } catch { /* ignore */ }
        } catch { /* status never breaks the sim */ }
    }

    exportPcap(): Uint8Array | null {
        return this.netLink ? this.netLink.exportPcap() : null;
    }

    /** TX: drain the engine's relay queue into the gateway (≤64 frames, the
     *  engine's own cap). RX: feed queued gateway frames back, ≤8 per tick.
     *  WASM memory is re-viewed after EVERY ABI call that may grow it. */
    private pumpGateway(): void {
        const w = this.w, link = this.netLink;
        if (!w || !this.emu || !link) return;
        const n = Number(w.esp32sim_ethernet_take(this.emu)) || 0;
        for (let i = 0; i < Math.min(n, 64); i++) {
            const p = Number(w.esp32sim_ethernet_ptr(this.emu, i)) || 0;
            const len = Number(w.esp32sim_ethernet_len(this.emu, i)) || 0;
            if (!p || len < 14 || len > 1522) continue;
            const frame = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len).slice();
            try {
                link.send(frame);
                this.netFramesOut++;
                if (this.netFramesOut === 1) console.log('[Esp32ScRunner] gateway frames', JSON.stringify({ out: this.netFramesOut, in: this.netFramesIn }));
            } catch { /* send never breaks the sim */ }
        }
        if (typeof w.esp32sim_espnow_take === 'function'
            && typeof w.esp32sim_espnow_ptr === 'function'
            && typeof w.esp32sim_espnow_len === 'function') {
            const en = Number(w.esp32sim_espnow_take(this.emu)) || 0;
            for (let i = 0; i < Math.min(en, 64); i++) {
                const p = Number(w.esp32sim_espnow_ptr(this.emu, i)) || 0;
                const len = Number(w.esp32sim_espnow_len(this.emu, i)) || 0;
                if (!p || len < 28 || len > 1518) continue;
                const raw = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, len);
                const marked = new Uint8Array(4 + len);
                marked[0] = 0xE5; marked[1] = 0x50; marked[2] = 0x4E; marked[3] = 0x57;
                marked.set(raw, 4);
                try {
                    link.send(marked);
                    this.netFramesOut++;
                } catch { /* send never breaks the sim */ }
            }
        }
        for (let i = 0; i < 8 && this.netRx.length > 0; i++) {
            const frame = this.netRx.shift();
            if (!frame) break;
            try {
                const isEspNow = frame.length > 4
                    && frame[0] === 0xE5 && frame[1] === 0x50 && frame[2] === 0x4E && frame[3] === 0x57;
                if (isEspNow) {
                    if (typeof w.esp32sim_espnow_receive === 'function'
                        && this.withBytes(frame.subarray(4), (p, len) => w.esp32sim_espnow_receive(this.emu, p, len)) === 0) {
                        this.netFramesIn++;
                    }
                } else if (this.withBytes(frame, (p, len) => w.esp32sim_ethernet_receive(this.emu, p, len)) === 0) {
                    this.netFramesIn++;
                    if (this.netFramesIn === 1) console.log('[Esp32ScRunner] gateway frames', JSON.stringify({ out: this.netFramesOut, in: this.netFramesIn }));
                }
            } catch { /* inject never breaks the sim */ }
        }
        this.publishNetStatus();
    }

    /** Close the socket and restore the built-in VirtualNet path. */
    private stopGateway(): void {
        if (this.netLink) {
            console.log('[Esp32ScRunner] gateway frames', JSON.stringify({ out: this.netFramesOut, in: this.netFramesIn, ip: this.netIp }));
        }
        try { this.netLink?.close(); } catch { /* ignore */ }
        this.netLink = null;
        this.netRx = [];
        this.netUp = false;
        this.netIp = '';
        if (this.w && this.emu && typeof this.w.esp32sim_ethernet_relay === 'function') {
            try { this.w.esp32sim_ethernet_relay(this.emu, 0); } catch { /* ignore */ }
        }
    }

    /** Step budget is guest CYCLES (not instructions): 160k/240k cycles per ms
     *  at the chip's native clock. Keep the 8 ms base tick under the per-tick
     *  cap. A slow engine simply takes longer wall time — the A/B number is
     *  the guest/wall ratio measured from the guest's millis(). */
    protected budgetForDelta(deltaMs: number): number {
        return Math.floor(Math.max(0, deltaMs) * (this.cfg.cpuHz / 1000) * Math.max(0.05, Number(this.speed) || 1));
    }
    protected maxBudgetPerTick(): number { return 4_000_000; }
    protected cyclesPerMicrosecond(): number { return this.cfg.cpuHz / 1_000_000; }

    /** Build the paced REPL line queue using base64 chunks so indentation,
     *  quotes, and newlines never corrupt, and wait for `>>> ` between lines. */
    private startPythonInject(): void {
        try {
            const script = this.pyScript.replace(/\r\n/g, '\n');
            const bytes = new TextEncoder().encode(script);
            let bin = '';
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            const b64 = btoa(bin);
            const lines: string[] = ['_b=b""'];
            for (let i = 0; i < b64.length; i += 48) {
                lines.push(`_b+=b"${b64.slice(i, i + 48)}"`);
            }
            lines.push('import ubinascii;exec(ubinascii.a2b_base64(_b).decode())');
            this.pyPendingLines = lines;
            this.pyQueue = '';
            this.pyQueuePos = 0;
            this.pyWaitingPrompt = false;
        } catch { /* retry next pump */ }
    }

    /** Paced MP inject: `esp32sim_in_text` `{t:'serial', line}` appends `\n`,
     *  so send one complete line per `>>> ` prompt. */
    private pumpPythonInject(): void {
        if (!this.isMicroPython || !this.pyScript.trim() || !this.w || !this.emu) return;
        const now = Date.now();
        if (now - this.pyLastPumpMs < 40) return;
        this.pyLastPumpMs = now;
        try {
            if (this.pyPromptSeen && this.pyInjectAttempts === 0) {
                this.startPythonInject();
                this.pyInjectAttempts = 1;
            }
            if (this.pyPromptSeen && this.pyPendingLines.length > 0) {
                const nextLine = this.pyPendingLines.shift()!;
                this.pyPromptSeen = false;
                this.pyUartTail = '';
                const msg = JSON.stringify({ t: 'serial', line: nextLine, src: 'uart0' });
                this.withText(msg, (p, n) => this.w.esp32sim_in_text(this.emu, p, n));
            }
        } catch { /* retry next tick */ }
    }

    /** Drain the esp32sim outbox. Every kind-1 message is JSON text; serial
     *  rows are the guest's TX bytes. Other rows (board/stat/emu) are kept as
     *  boot evidence only. */
    private drainOut(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        const dec = new TextDecoder();
        let n = 0;
        try { n = Number(w.esp32sim_out_take(this.emu)) || 0; } catch { return; }
        if (this.bleEnabled && typeof w.esp32sim_ble_virtual_take === 'function' && typeof w.esp32sim_ble_ptr === 'function') {
            try {
                for (;;) {
                    const c = Number(w.esp32sim_ble_virtual_take(this.emu)) || 0;
                    if (!c) break;
                    const bp = Number(w.esp32sim_ble_ptr(this.emu)) || 0;
                    if (!bp) break;
                    const rawLine = dec.decode(new Uint8Array(w.memory.buffer, bp, c));
                    // Engine kept-lines omit the "[ble] " prefix (wasm API contract);
                    // normalize to the CLI format the host-truth needles expect.
                    const line = rawLine.startsWith('[ble] ') ? rawLine : `[ble] ${rawLine}`;
                    if (this.bleLines.length < 64) this.bleLines.push(line);
                }
                // The virtual peer connects to the guest as soon as it advertises.
                if (this.bleConnectCmd && this.bleConnectRc < 0
                    && this.bleLines.some((l) => l.includes(' advertising '))
                    && typeof w.esp32sim_ble_virtual_command === 'function') {
                    this.bleConnectRc = this.withText(this.bleConnectCmd, (p, k) => Number(w.esp32sim_ble_virtual_command(this.emu, p, k)) || 0) ?? -1;
                    this.publishBleState();
                }
                // Board-only circuits have no component model to publish state
                // through; console lines are the host-truth tap. Log once after
                // the emulator itself reports the connection.
                if (!this.bleConnectedLogged && this.bleConnectRc === 0
                    && this.bleLines.some((l) => l.includes('connected handle='))) {
                    this.bleConnectedLogged = true;
                    console.log('[Esp32ScRunner] BLE host truth', JSON.stringify({
                        elfRc: this.bleElfRc, connect: this.bleConnectCmd, connectRc: this.bleConnectRc,
                        lines: this.bleLines.slice(),
                    }));
                }
            } catch { /* BLE telemetry never breaks the serial drain */ }
        }
        for (let i = 0; i < n; i++) {
            try {
                const kind = Number(w.esp32sim_out_kind(this.emu, i)) || 0;
                const p = Number(w.esp32sim_out_ptr(this.emu, i)) || 0;
                const len = Number(w.esp32sim_out_len(this.emu, i)) || 0;
                if (kind !== 1 || len === 0) continue;
                const raw = dec.decode(new Uint8Array(w.memory.buffer, p, len));
                this.outMessages++;
                let msg: any;
                try { msg = JSON.parse(raw); } catch { continue; }
                if (msg && msg.t === 'serial' && typeof msg.data === 'string') {
                    for (let k = 0; k < msg.data.length; k++) this.txQueue.push(msg.data.charCodeAt(k) & 0xff);
                    if (this.isMicroPython) {
                        this.pyUartTail = (this.pyUartTail + msg.data).slice(-64);
                        if (this.pyUartTail.includes('>>> ')) this.pyPromptSeen = true;
                    }
                } else if (msg && msg.t === 'board') {
                    if (this.boards.length < 4) this.boards.push(msg);
                } else if (msg && msg.t === 'emu' && typeof msg.msg === 'string') {
                    if (this.logs.length < 64) this.logs.push(msg.msg);
                }
            } catch { /* one malformed row never breaks the drain */ }
        }
    }

    private withBytes(buf: Uint8Array, f: (ptr: number, len: number) => any): any {
        const p = Number(this.w.esp32sim_alloc(buf.length)) || 0;
        if (!p) return undefined;
        try {
            new Uint8Array(this.w.memory.buffer, p, buf.length).set(buf);
            return f(p, buf.length);
        } finally {
            try { this.w.esp32sim_free(p, buf.length); } catch { /* ignore */ }
        }
    }

    private withText(s: string, f: (ptr: number, len: number) => any): any {
        return this.withBytes(new TextEncoder().encode(s), f);
    }

    /** Field names of `esp32sim_jit_stats` in ABI order (docs/wasm.md;
     *  `emu_core::JitStats::fields`). Shared shape with worker.js `stats` op. */
    private static readonly JIT_STATS_FIELDS = ['jit_enabled', 'blocks_built', 'block_flushes',
        'blocks_compiled', 'resident_blocks', 'translated_instructions', 'jit_retired_instructions',
        'interpreted_instructions', 'fallbacks', 'cache_hits', 'code_bytes', 'fused_loop_fires',
        'insn_count'];

    /** Read the aggregated JIT/block counters once after boot and log them.
     *  Telemetry only: a missing export or alloc failure logs nothing extra
     *  and never breaks boot. Reset per loadFirmware via jitStatsLogged. */
    private logJitStatsOnce(): void {
        if (this.jitStatsLogged) return;
        const w = this.w;
        if (!w || !this.emu || typeof w.esp32sim_jit_stats !== 'function') return;
        this.jitStatsLogged = true;
        try {
            const fields = Esp32ScRunner.JIT_STATS_FIELDS;
            const p = Number(w.esp32sim_alloc(fields.length * 8)) || 0;
            if (!p) return;
            try {
                const n = Number(w.esp32sim_jit_stats(this.emu, p, fields.length)) || 0;
                const dv = new DataView((w.memory as WebAssembly.Memory).buffer, p, 8 * n);
                const stats: Record<string, number> = {};
                for (let i = 0; i < n; i++) stats[fields[i]] = Number(dv.getBigUint64(i * 8, true));
                console.log('[Esp32ScRunner] jit stats', JSON.stringify({ chip: this.chip, ...stats }));
            } finally { try { w.esp32sim_free(p, fields.length * 8); } catch { /* ignore */ } }
        } catch { /* telemetry never breaks boot */ }
    }

    /** Deterministic 160x120 PPM (P6) host still for the ESP32-CAM camera
     *  model: pixel p = [p&0xff, (p/160)&0xff, (p*7)&0xff], the same pattern
     *  as the engine's classic-camera Rust fixture. Loaded with
     *  esp32sim_load(kind=7); the board model converts it to the guest's
     *  configured format (RGB565/YUV422/JPEG-verbatim). */
    private makeCamStillPpm(): Uint8Array {
        const w = 160, h = 120;
        const head = new TextEncoder().encode(`P6\n${w} ${h}\n255\n`);
        const out = new Uint8Array(head.length + w * h * 3);
        out.set(head, 0);
        let o = head.length;
        for (let p = 0; p < w * h; p++) {
            out[o++] = p & 0xff;
            out[o++] = (p / w) & 0xff;
            out[o++] = (p * 7) & 0xff;
        }
        return out;
    }

    private pinNumber(ref: string): number {
        const m = /^(?:GPIO|GP|D)?(\d{1,2})$/i.exec(String(ref || '').trim());
        return m ? Number(m[1]) : -1;
    }

    /** Chip-specific ADC GPIO set. VP/VN are classic-only legacy aliases;
     *  S3/C3/C6 use the numeric ADC pins from the chip's host-bridge proof. */
    private adcGpio(label: string): number {
        const upper = String(label || '').toUpperCase();
        if (this.chip === 'esp32') {
            if (upper === 'VP') return 36;
            if (upper === 'VN') return 39;
        }
        const m = /^(?:GPIO)?(\d{1,2})$/i.exec(String(label || '').trim());
        if (!m) return -1;
        const n = Number(m[1]);
        return this.cfg.adcPins.includes(n) ? n : -1;
    }

    /** Addresses of wired I2C models. `collectI2CSlaveAddresses` misses models
     *  whose address is implicit (SSD1306/AT24 defaults), so add those. */
    private i2cAddresses(): number[] {
        const out = new Set<number>(collectI2CSlaveAddresses({ instances: this.instances, compAttrById: this.compAttrById } as any));
        try {
            for (const inst of this.instances.values()) {
                const type = `${String((inst as any)?.type || '')} ${String((inst as any)?.id || '')}`.toLowerCase();
                if (type.includes('ssd1306') || type.includes('oled')) out.add(0x3c);
                if (type.includes('mpu6050')) out.add(0x68);
                if (type.includes('eeprom') || type.includes('at24')) out.add(0x50);
            }
        } catch { /* ignore */ }
        return [...out];
    }

    /** True for 'byte'-mode slaves whose onI2CReadRequest ignores the
     *  register argument (SHT31-class command devices): every probed
     *  register returns the identical stream. True register-pointer
     *  devices (RTC/MPU/MCP23017/...) shift the stream with the register.
     *  All-zero equal streams (uninitialised PWM register files) and any
     *  probe fault stay pointer mode (status quo). */
    private i2cPointerless(inst: any): boolean {
        try {
            const reads: number[][] = [];
            for (const reg of [0, 1, 0x2c, 0xfe]) {
                const raw = inst?.onI2CReadRequest?.(reg, 16);
                if (!Array.isArray(raw) || raw.length === 0) return false;
                reads.push(raw.slice(0, 16).map((v: any) => Number(v) & 0xff));
            }
            const first = reads[0];
            if (!first.some((b) => b !== 0)) return false;
            return reads.every((r) => r.length === first.length && r.every((b, i) => b === first[i]));
        } catch { return false; }
    }

    /** Full 256-byte register snapshot for one register-map slave. */
    private regfileSnapshot(inst: any): Uint8Array | null {
        try {
            const raw = inst?.onI2CReadRequest?.(0, 256);
            if (!Array.isArray(raw)) return null;
            const out = new Uint8Array(256);
            out.set(raw.slice(0, 256).map((v: any) => Number(v) & 0xff));
            return out;
        } catch { return null; }
    }

    /** Install the shared host bus bridges for the wired component models and
     *  pre-stage neutral reply bytes before the guest's first instruction. */
    private wireBusBridges(): void {
        if (!this.w || !this.emu || !this.bridgeLive) return;
        const self = this;
        const ctx: any = {
            boardId: this.boardId,
            onStateUpdate: (msg: any) => { try { this.onStateUpdate(msg); } catch { /* ignore */ } },
            getSimTimeMs: () => { try { return this.getSimulatedTimeMs(); } catch { return 0; } },
            instances: this.instances,
            compAttrById: this.compAttrById,
            pinToNet: (this as any).pinToNet,
            boardPinLevel: (pin: string) => {
                try { const v = (this.pinStates as any)?.[pin]; return typeof v === 'boolean' ? v : null; }
                catch { return null; }
            },
        };
        this.i2cAddrs = this.i2cAddresses();
        const addrs = this.i2cAddrs;
        if (addrs.length) {
            this.i2cBridge = createI2CBridge(ctx);
            // No count cap: the engine bridge stores slots in a
            // HashMap<(bus, addr), I2cSlot> (addr <= 127 per call), so the
            // ABI supports every wired address; a runner-side slice would
            // silently starve the 9th/10th slaves (never ACKed in-engine).
            for (const a of addrs) {
                // 0xff idle reads until the model supplies real bytes in tickEnd.
                this.withBytes(new Uint8Array(32).fill(0xff), (p, n) => this.w.esp32sim_bridge_i2c_set(this.emu, 0, a & 0x7f, p, n));
            }
            // Register-map slaves (onI2CReadRequest) get a synchronous engine
            // register file instead of the staged-reply queue: guest reads
            // are served from the shadow at read time (no one-transaction
            // lag, no 0xFF pre-stage). The shadow is refreshed per tick from
            // the host model via regfile_update (pointer preserved).
            // Pointer-less slaves are excluded: the engine regfile treats a
            // write's first byte as a register pointer, so a command byte
            // (BH1750 0x10, SHT31 0x2C) would point reads into a zero-filled
            // shadow forever. They keep the staged-reply queue path below,
            // which replays the write to the model and stages its read
            // stream back for the guest's next read (loop reads converge).
            try {
                this.regfileSlaves = [];
                const setRf = (this.w as any)?.esp32sim_bridge_i2c_regfile_set;
                if (typeof setRf === 'function') {
                    for (const inst of this.instances.values()) {
                        if (typeof (inst as any)?.onI2CReadRequest !== 'function') continue;
                        // Excluded pointer-less modes (see note above):
                        // 'noreg' declares it (BH1750, PCF8574); 'byte' is the
                        // I2CProtocol default shared by true pointer devices
                        // (kept) and misdeclared command devices like SHT31,
                        // discriminated by the register-invariance probe.
                        const mirrorMode = String((inst as any)?.i2cMirrorMode || 'byte');
                        if (mirrorMode === 'noreg') continue;
                        // Word-register slaves (i2cRegStride 2: INA219,
                        // ADS1115) cannot use the engine regfile: its
                        // shadow is byte-indexed (reg_width is the ADDRESS
                        // width, pointer advances per byte), so guest reg 2
                        // reads shadow[2..3] = register 1's hi/lo instead of
                        // register 2's word. They keep the staged-reply
                        // queue path (primed/loop reads converge), like
                        // 'noreg' above. Pico's engine set_regmap carries a
                        // real stride; esp32sim's regfile_set has none.
                        const regStride = Math.max(1, Math.min(2, Number((inst as any)?.i2cRegStride) || 1));
                        if (regStride > 1) continue;
                        if (mirrorMode === 'byte' && this.i2cPointerless(inst)) continue;
                        const attrs: any = this.compAttrById.get(String((inst as any)?.id || '')) || {};
                        let addr: number = NaN;
                        try { addr = Number((inst as any)?.getI2CAddress?.() ?? attrs?.address ?? attrs?.i2cAddress ?? attrs?.addr); } catch { addr = NaN; }
                        if (!Number.isFinite(addr)) continue;
                        addr &= 0x7f;
                        if (!addrs.includes(addr)) continue;
                        const data = this.regfileSnapshot(inst);
                        if (!data) continue;
                        const rc = Number(this.withBytes(data, (p, n) => setRf(this.emu, 0, addr, 1, p, n)));
                        if (rc === 0) this.regfileSlaves.push({ addr, inst });
                    }
                }
            } catch { /* regfile install never breaks boot */ }
        }
        try { this.buildNeoMap(); } catch { /* neo map never breaks wiring */ }
        let hasSpi = false;
        try {
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onSPIByte === 'function' || typeof (inst as any)?.onSPIByteExchange === 'function') { hasSpi = true; break; }
            }
        } catch { /* ignore */ }
        if (hasSpi) {
            this.spiBridge = createSPIBridge(ctx);
            this.buildSpiDcMap();
            // Register (host, CS -> DC) mappings so the engine stamps the DC
            // level into each SPI txn record at the transfer instant; the
            // drain then attributes command vs data exactly instead of the
            // slice-edge heuristics (which misread phases straddling ticks).
            try {
                const dcSet = (this.w as any).esp32sim_bridge_spi_dc_set;
                console.warn('[dcset] entries=' + this.spiDcEntries.length + ' fn=' + typeof dcSet);
                if (typeof dcSet === 'function') {
                    const boardType = String((this.instances.get(this.boardId) as any)?.type || this.chip || '');
                    for (const ent of this.spiDcEntries) {
                        let host = 2;
                        try {
                            for (const wire of (this as any).currentWires || []) {
                                const to = String(wire?.to || '');
                                const sep = to.indexOf(':');
                                if (sep < 0 || to.slice(0, sep) !== String((ent.inst as any)?.id || '')) continue;
                                const pn = to.slice(sep + 1);
                                if (/^(SCK|CLK|SCL)$/i.test(pn)) {
                                    const bp = String(wire?.from || '').split(':')[1] || '';
                                    // bus-bridge bus indices (VSPI=1/HSPI=2) map to
                                    // engine GP-SPI hosts (2/3): offset by one.
                                    host = spiBusForSck(boardType, bp) + 1;
                                    break;
                                }
                            }
                        } catch { /* default host 2 */ }
                        // Register on BOTH GP-SPI hosts: Arduino's default SPI
                        // object routes HSPI (engine host 3) onto VSPI pins
                        // (18/23/5), so SCK-pin derivation alone picks the
                        // wrong host (proven by [spidbg]: transfers on host 3,
                        // stamps keyed on host 2 never fired).
                        for (const cs of ent.csGpios) for (const dc of ent.dcGpios) for (const h2 of [2, 3]) {
                            try { const rc = dcSet(this.emu, h2, cs, dc); console.warn('[dcset] host=' + h2 + ' cs=' + cs + ' dc=' + dc + ' rc=' + rc); } catch { /* ignore */ }
                        }
                    }
                }
            } catch { /* dc registration never breaks wiring */ }
            // Synchronous SPI slaves (MFRC522/NRF24/CC1101/MCP3008/SD): the
            // engine answers guest transfers itself, so register-read
            // protocols see correctly aligned replies with no tick lag.
            try {
                const slaveSet = (this.w as any).esp32sim_bridge_spi_slave_set;
                if (typeof slaveSet === 'function') {
                    const KINDS: Record<string, number> = { mfrc522: 1, nrf24l01: 2, cc1101: 3, mcp3008: 4, 'sd-card': 5 };
                    const boardType2 = String((this.instances.get(this.boardId) as any)?.type || this.chip || '');
                    for (const inst of this.instances.values()) {
                        const type = String((inst as any)?.type || '').toLowerCase().replace(/^(openhw|wokwi)-/, '');
                        const kind = KINDS[type];
                        if (!kind) continue;
                        const id = String((inst as any)?.id || '');
                        let csGpio = -1;
                        let host = 2;
                        for (const wire of (this as any).currentWires || []) {
                            const to = String(wire?.to || '');
                            const sep = to.indexOf(':');
                            if (sep < 0 || to.slice(0, sep) !== id) { continue; }
                            const pn = to.slice(sep + 1);
                            const bp = String(wire?.from || '').split(':')[1] || '';
                            const g = this.pinNumber(bp);
                            if (/^(CS|CSN|SDA|SCE)$/i.test(pn) && g >= 0) csGpio = g;
                            if (/^(SCK|CLK|SCL)$/i.test(pn) && g >= 0) host = spiBusForSck(boardType2, bp) + 1;
                        }
                        if (csGpio < 0) continue;
                        let cfg = new Uint8Array(0);
                        const attrs: any = this.compAttrById.get(id) || {};
                        if (kind === 4) {
                            const volts = [attrs.vref ?? 5, attrs.ch0 ?? 0, attrs.ch1 ?? 1, attrs.ch2 ?? 2, attrs.ch3 ?? 3, attrs.ch4 ?? 4, attrs.ch5 ?? 1.5, attrs.ch6 ?? 2.5, attrs.ch7 ?? 3.5].map(Number);
                            cfg = new Uint8Array(36);
                            const dv = new DataView(cfg.buffer);
                            volts.forEach((v, i) => dv.setFloat32(i * 4, Number.isFinite(v) ? v : 0, true));
                        } else if (kind === 1) {
                            const parts = String(attrs.cardUID || 'DE AD BE EF').trim().split(/\s+/).map((s) => parseInt(s, 16)).filter((n) => Number.isFinite(n));
                            if (parts.length === 4) cfg = Uint8Array.from(parts);
                        }
                        const rc = Number(this.withBytes(cfg, (rp2, rn2) => { const r1 = slaveSet(this.emu, host, csGpio, kind, rp2, rn2); slaveSet(this.emu, host === 2 ? 3 : 2, csGpio, kind, rp2, rn2); return r1; }));
                        console.warn('[slavereg] ' + type + ' id=' + id + ' cs=' + csGpio + ' host=' + host + ' kind=' + kind + ' rc=' + rc);
                        if (rc === 0) { this.spiSlaveHosts.add(host); this.spiSlaveHosts.add(host === 2 ? 3 : 2); }
                    }
                }
            } catch { /* slave registration never breaks wiring */ }
            for (const host of [2, 3]) {
                // Seed exactly one idle byte: the slot must exist so the
                // bridge records txns, but a 16-byte 0xFF seed permanently
                // misaligned the reply stream (append-behind-tail keeps
                // unconsumed seeds ahead of staged exchange replies, so
                // guest register reads returned 0xFF for many bursts).
                this.withBytes(new Uint8Array([0xff]), (p, n) => this.w.esp32sim_bridge_spi_set(this.emu, host, p, n));
            }
        }
        void self;
    }

    /** Map SPI slaves that expose a DC pin (ILI9341/ST7789/EPD) to their board
     *  DC and CS GPIO numbers for per-transaction DC replay in tickBridge(). */
    private buildSpiDcMap(): void {
        try {
            const list: Array<{ inst: any; dcGpios: Set<number>; csGpios: Set<number> }> = [];
            const nets = (this as any).pinToNet as Map<string, number> | undefined;
            if (!nets) { this.spiDcEntries = []; return; }
            for (const inst of this.instances.values()) {
                try {
                    const hasByte = typeof (inst as any)?.onSPIByte === 'function';
                    const hasXchg = typeof (inst as any)?.onSPIByteExchange === 'function';
                    if (!hasByte && !hasXchg) continue;
                    if (!(inst as any)?.pins?.['DC']) continue;
                    let csName = 'CS';
                    try {
                        if (typeof (inst as any)?.getCSPinName === 'function') {
                            csName = String((inst as any).getCSPinName()) || 'CS';
                        }
                    } catch { csName = 'CS'; }
                    const dcNet = nets.get(`${(inst as any)?.id}:DC`);
                    if (dcNet === undefined) continue;
                    const csNet = nets.get(`${(inst as any)?.id}:${csName}`);
                    const dcGpios = new Set<number>();
                    const csGpios = new Set<number>();
                    for (const [node, netId] of nets) {
                        const sep = node.indexOf(':');
                        if (sep < 0 || node.slice(0, sep) !== this.boardId) continue;
                        const g = this.pinNumber(node.slice(sep + 1));
                        if (g < 0) continue;
                        if (netId === dcNet) dcGpios.add(g);
                        if (csNet !== undefined && netId === csNet) csGpios.add(g);
                    }
                    if (dcGpios.size > 0) list.push({ inst, dcGpios, csGpios });
                } catch { /* one instance never breaks mapping */ }
            }
            this.spiDcEntries = list;
        } catch { /* dc map never breaks boot */ }
    }

    /** Board GPIOs wired to a NeoPixel DIN pin, for RMT frame replay. */
    private buildNeoMap(): void {
        try {
            const nets = (this as any).pinToNet as Map<string, number> | undefined;
            this.neoGpios = new Set<number>();
            if (!nets) return;
            for (const inst of this.instances.values()) {
                try {
                    if (typeof (inst as any)?.getNeoPixelPinName !== 'function') continue;
                    const pinName = String((inst as any).getNeoPixelPinName()) || 'DIN';
                    const net = nets.get(`${(inst as any)?.id}:${pinName}`);
                    if (net === undefined) continue;
                    for (const [node, netId] of nets) {
                        if (netId !== net) continue;
                        const sep = node.indexOf(':');
                        if (sep < 0 || node.slice(0, sep) !== this.boardId) continue;
                        const g = this.pinNumber(node.slice(sep + 1));
                        if (g >= 0) this.neoGpios.add(g);
                    }
                } catch { /* one instance never breaks mapping */ }
            }
        } catch { /* neo map never breaks boot */ }
    }

    /** Pair stashed GPIO DC/CS edges from this slice with drained SPI
     *  transactions so command bytes (DC=0) and pixel/data bytes (DC=1)
     *  replay with the right DC level instead of the slice-final level. */
    private spiDcPlanForTxns(txns: Uint8Array[]): boolean[] | null {
        try {
            if (this.spiDcEntries.length !== 1 || txns.length === 0) return null;
            const ent = this.spiDcEntries[0];
            let dc = this.spiDcCarry === true;
            const csGroups: boolean[] = [];
            const dcEdges: boolean[] = [];
            for (const e of this.spiEdgeStash) {
                if (ent.dcGpios.has(e.gpio)) {
                    dc = !!e.high;
                    dcEdges.push(dc);
                }
                if (ent.csGpios.has(e.gpio) && !e.high) {
                    csGroups.push(dc);
                }
            }
            this.spiDcCarry = dc;

            if (csGroups.length === txns.length) return csGroups;
            if (dcEdges.length === txns.length) return dcEdges;
            if (csGroups.length > 1) {
                return txns.map((_, i) => !!csGroups[Math.min(i, csGroups.length - 1)]);
            }
            if (dcEdges.length === 0) {
                return new Array(txns.length).fill(dc);
            }
            // CS held low across writeCommand/writeData (e.g. Adafruit_ILI9341):
            // each DC=false pulse precedes a 1-byte command transaction.
            let remainingCmds = dcEdges.filter((d) => !d).length;
            if (remainingCmds > 0) {
                return txns.map((txn) => {
                    if (txn.length === 1 && remainingCmds > 0) {
                        remainingCmds--;
                        return false;
                    }
                    return true;
                });
            }
            return new Array(txns.length).fill(dcEdges[dcEdges.length - 1]);
        } catch { return null; }
    }

    /** Apply one replayed DC level to the mapped SPI slave before a txn. */
    private spiApplyDc(high: boolean): void {
        try {
            if (this.spiDcEntries.length !== 1) return;
            if (this.spiDcApplied === !!high) return;
            this.spiDcApplied = !!high;
            const ent = this.spiDcEntries[0];
            const v = high ? 3.3 : 0;
            try { (ent.inst as any)?.setPinVoltage?.('DC', v); } catch { /* ignore */ }
            try {
                const pins = (ent.inst as any)?.pins;
                if (pins && pins['DC']) { pins['DC'].isHigh = !!high; pins['DC'].voltage = v; }
            } catch { /* ignore */ }
            try { (ent.inst as any)?.onPinStateChange?.('DC', !!high, 0); } catch { /* ignore */ }
        } catch { /* dc never breaks feed */ }
    }

    /** Host component voltage → engine ADC raw count (12-bit, 3.3 V full scale). */
    private driveEsp32Adc(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        try {
            for (const [node, netId] of (this as any).pinToNet ?? []) {
                const sep = String(node).indexOf(':');
                if (sep < 0) continue;
                if (String(node).slice(0, sep) !== this.boardId) continue;
                const gpio = this.adcGpio(String(node).slice(sep + 1));
                if (gpio < 0) continue;
                let volts: number | null = null;
                // Prefer the member on the same wire-only solve net as the
                // board pin: pinToNet bridges passive bodies (resistors,
                // breadboard rows), so the first bridged member can be the
                // far side of a divider (0 V) while the node itself sits at
                // mid-rail — analogRead then wrongly returns 0 (observed:
                // 10k/10k divider node read 0 on ESP32).
                const solveNetOf = (this as any).inputSolveNetOf as Map<string, number> | undefined;
                const mySolveNet = solveNetOf?.get(node);
                const memberVolts = (sameSolveNet: boolean): number | null => {
                    for (const [node2, net2] of (this as any).pinToNet) {
                        if (net2 !== netId) continue;
                        const s2 = String(node2).indexOf(':');
                        if (s2 < 0 || String(node2).slice(0, s2) === this.boardId) continue;
                        if (sameSolveNet && (mySolveNet === undefined || solveNetOf?.get(node2) !== mySolveNet)) continue;
                        const inst = this.instances.get(String(node2).slice(0, s2));
                        const v = Number((inst as any)?.getPinVoltage?.(String(node2).slice(s2 + 1)));
                        if (Number.isFinite(v)) return v;
                    }
                    return null;
                };
                volts = memberVolts(true) ?? memberVolts(false);
                if (volts === null) continue;
                const raw = Math.max(0, Math.min(4095, Math.round((volts / 3.3) * 4095)));
                if (w.esp32sim_bridge_adc_set(this.emu, gpio, raw) === 0) this.bridgeStats.adcSets++;
            }
        } catch { /* ADC translator never breaks a tick */ }
    }

    /** Host-wired voltage on a touch pad -> engine touched state. The guest
     *  reads counts via touchRead (engine: ~300 touched / ~1000 untouched,
     *  ClassicAdc::measure_touch; S3 parity in RtcCntl::touch_measure), so a
     *  wired switch/button level is the model truth: HIGH (>1.0 V, the legacy
     *  esp32-emu runner's threshold) = touched, LOW = untouched. Without
     *  this pump the pad keeps its untouched default and touchRead never
     *  changes. Pins with no resolved net voltage are skipped (engine
     *  default stands). Value-change deduped (tickBridge runs per slice). */
    private driveEsp32Touch(): void {
        const w = this.w;
        if (!w || !this.emu || typeof (w as any).esp32sim_bridge_touch_set !== 'function') return;
        const pads = this.cfg.family === 'esp32s3'
            ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]
            : (this.cfg.family === 'esp32sc' || this.cfg.family === 'esp32_cam')
                ? [4, 0, 2, 15, 13, 12, 14, 27, 33, 32]
                : [];
        if (!pads.length) return;
        try {
            const last = ((this as any).__touchLast ??= new Map<number, boolean>()) as Map<number, boolean>;
            const seen = new Set<number>();
            for (const [node, netId] of (this as any).pinToNet ?? []) {
                const sep = String(node).indexOf(':');
                if (sep < 0) continue;
                if (String(node).slice(0, sep) !== this.boardId) continue;
                const gpio = this.pinNumber(String(node).slice(sep + 1));
                if (gpio < 0 || !pads.includes(gpio) || seen.has(gpio)) continue;
                seen.add(gpio);
                const solveNetOf = (this as any).inputSolveNetOf as Map<string, number> | undefined;
                const mySolveNet = solveNetOf?.get(node);
                const solved = (this as any).solvedNetVolts as Map<number, number> | undefined;
                let volts: number | null = mySolveNet !== undefined ? (solved?.get(mySolveNet) ?? null) : null;
                if (volts === null) {
                    const memberVolts = (sameSolveNet: boolean): number | null => {
                        for (const [node2, net2] of (this as any).pinToNet) {
                            if (net2 !== netId) continue;
                            const s2 = String(node2).indexOf(':');
                            if (s2 < 0 || String(node2).slice(0, s2) === this.boardId) continue;
                            if (sameSolveNet && (mySolveNet === undefined || solveNetOf?.get(node2) !== mySolveNet)) continue;
                            const inst = this.instances.get(String(node2).slice(0, s2));
                            const v = Number((inst as any)?.getPinVoltage?.(String(node2).slice(s2 + 1)));
                            if (Number.isFinite(v)) return v;
                        }
                        return null;
                    };
                    volts = memberVolts(true) ?? memberVolts(false);
                }
                if (volts === null) continue;
                const touched = volts > 1.0;
                if (last.get(gpio) === touched) continue;
                if ((w as any).esp32sim_bridge_touch_set(this.emu, gpio, touched ? 1 : 0) === 0) {
                    last.set(gpio, touched);
                    this.bridgeStats.touchSets++;
                }
            }
        } catch { /* touch translator never breaks a tick */ }
    }

    /** Board-output publish hook: the base fan-out reaches wired components
     *  but never the board's OWN pins, so a same-board wire (GPIO12->GPIO13
     *  loopback) left the far pin undriven in-engine (EXTI/PCNT counts stuck
     *  at 0). Mirror the F1 runner: after publishing, drive every other
     *  board pin on the same net through the bridge (output wins: a pin the
     *  guest itself drives is never masked). */
    protected override publishGpio(pinId: string, isHigh: boolean, analogV?: number, stampOverride?: number, edgeKind?: number): void {
        super.publishGpio(pinId, isHigh, analogV, stampOverride, edgeKind);
        this.fanOutBoardSelfNet(pinId, !!isHigh);
    }

    private fanOutBoardSelfNet(srcPinId: string, isHigh: boolean): void {
        try {
            const w = this.w;
            if (!w || !this.emu || typeof (w as any).esp32sim_bridge_gpio_set !== 'function') return;
            const srcNum = this.pinNumber(srcPinId);
            if (srcNum < 0) return;
            const netMap = (((this as any).pinToNet || null) as Map<string, number> | null);
            if (!netMap?.size) return;
            let net: number | undefined;
            for (const cand of [srcPinId, String(srcNum), `GPIO${srcNum}`, `GP${srcNum}`, `D${srcNum}`]) {
                net = netMap.get(`${this.boardId}:${cand}`);
                if (net !== undefined) break;
            }
            if (net === undefined) return;
            const seen = new Set<number>();
            for (const [node, netId] of netMap) {
                if (netId !== net) continue;
                const sep = node.indexOf(':');
                if (sep < 0 || node.slice(0, sep) !== this.boardId) continue;
                const n = this.pinNumber(node.slice(sep + 1));
                if (n < 0 || n === srcNum || seen.has(n)) continue;
                seen.add(n);
                try {
                    const s = Number((w as any).esp32sim_bridge_gpio_get?.(this.emu, n));
                    if (s >= 0 && (s & 4) !== 0) continue; // guest drives it: output wins
                } catch { /* unknown mode: source wins */ }
                try { (w as any).esp32sim_bridge_gpio_set(this.emu, n, isHigh ? 1 : 0); } catch { /* ignore */ }
            }
        } catch { /* board fan-out never breaks the tick */ }
    }

    /** Drain host-observed traffic from the WASM bridge into the shared model
     *  bridges, and stage their replies back into WASM for the next slice. */
    private tickBridge(): void {
        const w = this.w;
        if (!w || !this.emu || !this.bridgeLive) return;
        // GPIO output edges → host LEDs / protocol models.
        this.spiEdgeStash = [];
        const deferredGpioEdges: Array<{ pin: number; high: boolean; cycles: number }> = [];
        // Drain SPI bytes before dispatching this slice's GPIO edges: a
        // CS rise recorded in the same slice as its transfers must commit
        // the frame the transfers filled, not the empty frame before them
        // (multi-slave boards had no deferral whenever a DC-mapped display
        // was wired — spiDcEntries.length===0 gate — so MAX7219 latching
        // on CS deassert never saw its bytes). Deferral applies whenever
        // an SPI bridge exists; DC attribution still replays per-txn via
        // engine stamps / spiEdgeStash (spiDcPlanForTxns) during exchange.
        const deferGpioForSpi = !!this.spiBridge;
        try {
            const p = Number(w.esp32sim_alloc(16 * 128)) || 0;
            if (p) {
                try {
                    for (let iter = 0; iter < 32; iter++) {
                        const n = Number(w.esp32sim_bridge_gpio_take(this.emu, p, 128)) || 0;
                        if (!n) break;
                        const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, 16 * n);
                        const dv = new DataView(buf.buffer, buf.byteOffset);
                        for (let i = 0; i < n; i++) {
                            const pin = buf[i * 16 + 8], high = !!buf[i * 16 + 9];
                            const cycles = Number(dv.getBigUint64(i * 16, true));
                            this.bridgeStats.gpioEdges++;
                            if (this.spiDcEntries.length === 1) {
                                this.spiEdgeStash.push({ gpio: pin, high });
                                // Track DC level every tick, not only in slices
                                // that drain SPI txns: guest delays between
                                // phases span many slices, and the carry used
                                // to go stale (later data phases replayed with
                                // the previous command-phase DC=LOW).
                                if (this.spiDcEntries[0].dcGpios.has(pin)) this.spiDcCarry = !!high;
                            }
                            if (deferGpioForSpi) {
                                deferredGpioEdges.push({ pin, high, cycles });
                            } else {
                                // publishGpio owns the dedup state; never pre-set it here.
                                try { this.publishGpio(`GPIO${pin}`, high, undefined, cycles); } catch { /* ignore */ }
                                try { this.dispatchOptionalProtocols(`GPIO${pin}`, high, cycles); } catch { /* ignore */ }
                            }
                        }
                        if (n < 128) break;
                    }
                } finally { try { w.esp32sim_free(p, 16 * 128); } catch { /* ignore */ } }
            }
        } catch { /* GPIO tap never breaks a tick */ }
        // RMT TX frames → NeoPixel DIN replay + serial tap: the engine
        // delivers decoded data bits (one per RMT item); re-emit NeoPixel
        // pins as pin edges with standard timings so the JS/WASM edge
        // decoders latch real frames. Drained unconditionally (when the
        // ABI exists): the engine queue drops beyond 64 frames, and a
        // bare RMT TX board (no NeoPixel wiring, e.g. an NEC IR burst on
        // a free GPIO) must still be observable. The replay below stays
        // gated per-pin on NeoPixel wirings. Serial tap mirrors pumpCan's
        // HOST_TWAI_TX contract (engine truth, never guest self-report):
        // `HOST_RMT_TX:ch=<gpio>,words=<nbits>` per frame. Mapping
        // decision: the bridge frame is [gpio u8][nbits u32le][bits] and
        // carries no channel (the engine resolves channel→pin via the
        // SIGNAL0 mux before capture); no pin→RMT_SIG_OUT routing table
        // exists in this runner or arm-runner-base, so ch= carries the
        // frame's GPIO pin value.
        try {
            const rmtTake = (w as any).esp32sim_bridge_rmt_take;
            if (typeof rmtTake === 'function') {
                const cap = 65536;
                const p = Number(w.esp32sim_alloc(cap)) || 0;
                if (p) {
                    try {
                        const n = Number(rmtTake(this.emu, p, cap)) || 0;
                        if (n > 0) {
                            const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, n).slice();
                            const dv = new DataView(buf.buffer, buf.byteOffset);
                            const perUs = Math.max(1, Number(this.cyclesPerMicrosecond() || 240));
                            const hi1 = Math.round(0.8 * perUs), lo1 = Math.round(0.45 * perUs);
                            const hi0 = Math.round(0.4 * perUs), lo0 = Math.round(0.85 * perUs);
                            let cursor = this.simCycleCount + this.schedCursor;
                            let off = 0;
                            while (off + 5 <= n) {
                                const pin = buf[off];
                                const nb = dv.getUint32(off + 1, true);
                                const packed = Math.ceil(nb / 8);
                                if (off + 5 + packed > n) break;
                                off += 5;
                                const rmtLine = `HOST_RMT_TX:ch=${pin},words=${nb}\n`;
                                for (let k = 0; k < rmtLine.length; k++) this.txQueue.push(rmtLine.charCodeAt(k) & 0xff);
                                if (this.neoGpios.has(pin)) {
                                    for (let i = 0; i < nb; i++) {
                                        const bit = (buf[off + (i >> 3)] >> (7 - (i & 7))) & 1;
                                        try { this.publishGpio(`GPIO${pin}`, true, undefined, cursor); } catch { /* ignore */ }
                                        cursor += bit ? hi1 : hi0;
                                        try { this.publishGpio(`GPIO${pin}`, false, undefined, cursor); } catch { /* ignore */ }
                                        cursor += bit ? lo1 : lo0;
                                    }
                                    cursor += 60 * perUs; // latch (reset) gap
                                }
                                off += packed;
                            }
                        }
                    } finally { try { w.esp32sim_free(p, cap); } catch { /* ignore */ } }
                }
            }
        } catch { /* RMT replay never breaks a tick */ }
        // I2C: replay the controller's framed transactions into the host model.
        // The ABI reports real START/STOP/RW boundaries, so no display-library
        // byte heuristics are needed: each record is one guest Wire transaction
        // with the exact bytes it wrote or received.
        if (this.i2cBridge) {
            // Refresh slave addresses each tick: strap-addressed devices
            // (MCP23017/PCF8574 A0-A2, ADXL345 SDO) resolve their address
            // from live pin voltages, which are only seeded after the first
            // tick — collecting once at start permanently mis-attached them
            // at their default address.
            try {
                const prev = new Set(this.i2cAddrs);
                this.i2cAddrs = this.i2cAddresses();
                for (const a of this.i2cAddrs) {
                    if (prev.has(a)) continue;
                    try {
                        this.withBytes(new Uint8Array(32).fill(0xff), (rp, rn) => w.esp32sim_bridge_i2c_set(this.emu, 0, a & 0x7f, rp, rn));
                    } catch { /* seed never breaks a tick */ }
                }
            } catch { /* address refresh never breaks a tick */ }
            const cap = 32768;
            const p = Number(w.esp32sim_alloc(cap)) || 0;
            if (p) {
                try {
                    const n = Number(w.esp32sim_bridge_i2c_txn_take(this.emu, p, cap)) || 0;
                    if (n) {
                        const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, n).slice();
                        const dv = new DataView(buf.buffer, buf.byteOffset);
                        const staged = new Map<number, number[]>();
                        let off = 0;
                        while (off + 9 <= n) {
                            const addr = buf[off + 1] & 0x7f;
                            const flags = buf[off + 2];
                            const len = dv.getUint16(off + 4, true);
                            const end = off + 8 + len + 1;
                            if (end > n) break; // whole records only; the rest waits for the next tick
                            const read = (flags & 1) !== 0;
                            const data = buf.subarray(off + 8, off + 8 + len);
                            this.bridgeStats.i2cTxns++;
                            if (this.i2cAddrs.includes(addr)) {
                                try {
                                    // One model transaction per guest transaction: the
                                    // model sees the control byte at its real START and
                                    // commits its frame on its real STOP.
                                    this.i2cBridge.start(addr, read);
                                    for (let i = 0; i < data.length; i++) {
                                        if (read) {
                                            const b = Number(this.i2cBridge.read()) & 0xff;
                                            const queue = staged.get(addr) || [];
                                            queue.push(b);
                                            staged.set(addr, queue);
                                        } else {
                                            this.i2cBridge.write(data[i]);
                                            this.bridgeStats.i2cWrites++;
                                        }
                                    }
                                    try { this.i2cBridge.stop(); } catch { /* ignore */ }
                                } catch { /* model replay never breaks a tick */ }
                            }
                            off = end;
                        }
                        // Reply bytes the host model produced for read-mode
                        // transactions are staged back for the guest's NEXT read.
                        // Driven by real guest read records, not a synthetic poll.
                        for (const [addr, reply] of staged) {
                            if (!reply.length) continue;
                            // Register-file slaves are served synchronously by
                            // the engine shadow; staging a reply via i2c_set
                            // would switch the slot back to queue mode
                            // (set_queue clears the regfile), losing the
                            // guest pointer and corrupting the next reads.
                            if (this.regfileSlaves.some((s) => s.addr === addr)) continue;
                            this.bridgeStats.i2cReadBytes += reply.length;
                            try {
                                this.withBytes(Uint8Array.from(reply), (rp, rn) => w.esp32sim_bridge_i2c_set(this.emu, 0, addr, rp, rn));
                            } catch { /* reply stage never breaks a tick */ }
                        }
                        // Refresh register-file shadows from host models so the
                        // guest's next reads see current measurement registers
                        // (merge preserves the engine-side pointer).
                        try {
                            const upd = (w as any)?.esp32sim_bridge_i2c_regfile_update;
                            if (typeof upd === 'function') {
                                for (const s of this.regfileSlaves) {
                                    const snap = this.regfileSnapshot(s.inst);
                                    if (snap) this.withBytes(snap, (p, n) => upd(this.emu, 0, s.addr, 0, p, n));
                                }
                            }
                        } catch { /* regfile refresh never breaks a tick */ }
                    }
                } catch { /* I2C tap never breaks a tick */ }
                finally { try { w.esp32sim_free(p, cap); } catch { /* ignore */ } }
            }
        }
        // SPI: controller-framed transfers into the model, MISO back into WASM.
        if (this.spiBridge) {
            try {
                for (const host of [2, 3]) {
                    const cap = 32768;
                    const p = Number(w.esp32sim_alloc(cap)) || 0;
                    if (!p) continue;
                    try {
                        const txns: Uint8Array[] = [];
                        const dcStamps: (boolean | null)[] = [];
                        for (let iter = 0; iter < 16; iter++) {
                            const n = Number(w.esp32sim_bridge_spi_txn_take(this.emu, host, p, cap)) || 0;
                            if (!n) break;
                            const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, n).slice();
                            const dv = new DataView(buf.buffer, buf.byteOffset);
                            let off = 0;
                            while (off + 9 <= n) {
                                const len = dv.getUint16(off + 4, true);
                                const end = off + 8 + len + 1;
                                if (end > n) break;
                                txns.push(buf.subarray(off + 8, off + 8 + len));
                                { const fl = buf[off + 2]; dcStamps.push((fl & 16) ? !!(fl & 8) : null); }
                                this.bridgeStats.spiTxns++;
                                off = end;
                            }
                            if (n < cap - 64) break;
                        }
                        if (txns.length) {
                            // Discard the raw MOSI mirror of the framed bytes just
                            // delivered: slot.writes accumulates every byte the
                            // framed stream records, and the raw fallback below
                            // would otherwise replay already-delivered bytes as
                            // a fresh transaction on the next empty slice
                            // (observed: init sequence delivered twice, second
                            // pass corrupting CASET/RASET window state).
                            const takeRaw0 = (w as any).esp32sim_bridge_spi_take;
                            if (typeof takeRaw0 === 'function') {
                                for (let iter = 0; iter < 16; iter++) {
                                    const rawN = Number(takeRaw0(this.emu, host, p, cap)) || 0;
                                    if (!rawN || rawN < cap - 64) break;
                                }
                            }
                        }
                        if (!txns.length) {
                            const rawChunks: number[] = [];
                            const takeRaw = (w as any).esp32sim_bridge_spi_take;
                            if (typeof takeRaw === 'function') {
                                for (let iter = 0; iter < 16; iter++) {
                                    const rawN = Number(takeRaw(this.emu, host, p, cap)) || 0;
                                    if (!rawN) break;
                                    const rawBuf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, rawN);
                                    for (let i = 0; i < rawN; i++) rawChunks.push(rawBuf[i]);
                                    if (rawN < cap - 64) break;
                                }
                            }
                            if (!rawChunks.length) continue;
                            txns.push(Uint8Array.from(rawChunks));
                            dcStamps.push(null);
                            this.bridgeStats.spiTxns++;
                        }
                        // Engine-stamped DC (flags bit4+bit3) is exact; use it
                        // when every record in this batch carries a stamp.
                        const dcPlan = (dcStamps.length === txns.length && dcStamps.every((x) => x !== null))
                            ? (dcStamps as boolean[])
                            : this.spiDcPlanForTxns(txns);
                        this.spiDcApplied = null;
                        const reply: number[] = [];
                        let byteIndex = 0;
                        for (let t = 0; t < txns.length; t++) {
                            if (dcPlan) this.spiApplyDc(!!dcPlan[t]);
                            const txn = txns[t];
                            for (let i = 0; i < txn.length; i++) {
                                reply.push(Number(this.spiBridge.exchange(txn[i], byteIndex++)) & 0xff);
                            }
                        }
                        // Single-slave models (MAX7219) commit the frame on CS
                        // deassert; our records carry MOSI boundaries but not the
                        // deassert instant, so synthesize it after the frame.
                        let slaves: any[] = [];
                        try {
                            for (const inst of this.instances.values()) {
                                if (typeof inst?.onSPIByte === 'function' || typeof inst?.onSPIByteExchange === 'function') slaves.push(inst);
                            }
                        } catch { /* ignore */ }
                        if (slaves.length === 1) {
                            try {
                                const inst = slaves[0];
                                // Mid-transaction slaves (SD block write / partial
                                // command frame) must not see a synthesized CS
                                // deassert+reassert between tick batches: the
                                // reassert clears writeState/commandFrame and
                                // corrupts multi-batch transactions (live-verified:
                                // ESP32 SD-SPI payload byte 0x9F hit the legacy
                                // probe after a mid-write synth cycle). The real
                                // guest CS edge publishes after this block.
                                const midTxn = !!inst.writeState || (Array.isArray(inst.commandFrame) && inst.commandFrame.length > 0);
                                // DC-mapped display slaves: the real CS rising
                                // edge was already published during this slice's
                                // GPIO drain (before the SPI exchange), so it
                                // flushed an empty frame and flipped csActive
                                // false — the synth below then skipped and the
                                // batched pixels never committed (ILI9341/
                                // ST7735 writeCount stayed 0). If the edge
                                // stash shows a real CS rise this slice, repeat
                                // the deassert after the exchange regardless.
                                const dcEnt = this.spiDcEntries.length === 1 ? this.spiDcEntries[0] : null;
                                const csRose = !!dcEnt && this.spiEdgeStash.some((e) => dcEnt.csGpios.has(e.gpio) && e.high);
                                if ((!midTxn || csRose) && (dcEnt ? csRose : (inst.csActive ?? inst.state?.csActive)) && typeof inst.onPinStateChange === 'function') {
                                    let pin = 'CS';
                                    try { if (typeof inst.getCSPinName === 'function') pin = String(inst.getCSPinName()) || 'CS'; } catch { /* default */ }
                                    try { inst.onPinStateChange(pin, true, 0); } catch { /* ignore */ }
                                    if (Array.isArray(inst._frame)) inst._frame.length = 0;
                                }
                            } catch { /* ignore */ }
                        }
                        this.bridgeStats.spiBytes += reply.length;
                        if (!this.spiSlaveHosts.has(host)) {
                            this.withBytes(Uint8Array.from(reply), (rp, rn) => w.esp32sim_bridge_spi_set(this.emu, host, rp, rn));
                        }
                    } finally { try { w.esp32sim_free(p, cap); } catch { /* ignore */ } }
                }
            } catch { /* SPI tap never breaks a tick */ }
        }
        this.spiEdgeStash = [];
        for (const e of deferredGpioEdges) {
            try { this.publishGpio(`GPIO${e.pin}`, e.high, undefined, e.cycles); } catch { /* ignore */ }
            try { this.dispatchOptionalProtocols(`GPIO${e.pin}`, e.high, e.cycles); } catch { /* ignore */ }
        }
        this.driveEsp32Adc();
        this.driveEsp32Touch();
        this.driveEsp32Pwm();
        this.driveEsp32I2s();
    }

    /** Guest I2S TX → host DAC/amplifier models (MAX98357/PCM5102 frames).
     *  The engine take is consume-offset: it returns only frames after its
     *  per-port cursor, so every returned sample is new — the same entry
     *  point the esp32-emu I2S pump uses. Chips without TX capture
     *  (C3/C6) simply return zero samples and stay silent. */
    private driveEsp32I2s(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        try {
            let hasDac = false;
            for (const inst of this.instances.values()) {
                if (typeof (inst as any)?.onI2SFrame === 'function') { hasDac = true; break; }
            }
            if (!hasDac) return;
            const cap = 8192;
            const p = Number(w.esp32sim_alloc(cap)) || 0;
            if (!p) return;
            try {
                const n = Number(w.esp32sim_bridge_i2s_take(this.emu, 0, p, cap)) || 0;
                if (!n) return;
                const buf = new Uint8Array((w.memory as WebAssembly.Memory).buffer, p, n * 2).slice();
                const dv = new DataView(buf.buffer, buf.byteOffset);
                for (let i = 0; i + 1 < n; i += 2) {
                    const l = dv.getInt16(i * 2, true);
                    const r = dv.getInt16(i * 2 + 2, true);
                    for (const inst of this.instances.values()) {
                        try {
                            if (typeof (inst as any).onI2SFrame !== 'function') continue;
                            (inst as any).onI2SFrame(0, (l << 16) | 0, 16);
                            (inst as any).onI2SFrame(1, (r << 16) | 0, 16);
                            this.bridgeStats.i2sFrames++;
                        } catch { /* one DAC never breaks a tick */ }
                    }
                }
            } finally { try { w.esp32sim_free(p, cap); } catch { /* ignore */ } }
        } catch { /* I2S TX tap never breaks a tick */ }
    }

    /** Feed the engine's LEDC snapshot into wired host actuator models. The
     *  shared base only forwards digital edges as `isHigh`, so a duty cycle
     *  (needed for an LED dim / servo pulse) would otherwise be lost. Reads
     *  the same bridge exports the clone component proof stages in WASM. */
    private driveEsp32Pwm(): void {
        const w = this.w;
        if (!w || !this.emu) return;
        try {
            for (const [node, netId] of (this as any).pinToNet ?? []) {
                const sep = String(node).indexOf(':');
                if (sep < 0 || String(node).slice(0, sep) !== this.boardId) continue;
                const pin = this.pinNumber(String(node).slice(sep + 1));
                if (pin < 0) continue;
                let hz = 0, raw = -1;
                try {
                    hz = Number(w.esp32sim_bridge_pwm_hz(this.emu, pin)) || 0;
                    raw = Number(w.esp32sim_bridge_pwm_duty(this.emu, pin));
                } catch { continue; }
                if (hz <= 0 || !Number.isFinite(raw) || raw < 0 || raw > 0xffff) continue;
                const duty = raw / 0xffff;
                // LEDC's raw duty is a known fraction of 65535, so the pulse
                // width is exact enough for servos/buzzers; publishing only
                // frequency+duty left PWMProtocol's 4-sample window with an
                // undefined pulseUs and no settled signal.
                const pulseUs = duty > 0 ? (duty / hz) * 1e6 : 0;
                const periodUs = 1e6 / hz;
                for (const [node2, net2] of (this as any).pinToNet) {
                    if (net2 !== netId) continue;
                    const s2 = String(node2).indexOf(':');
                    if (s2 < 0 || String(node2).slice(0, s2) === this.boardId) continue;
                    const inst = this.instances.get(String(node2).slice(0, s2));
                    if (!inst) continue;
                    const pinId = String(node2).slice(s2 + 1);
                    try { (inst as any).state.pwmWidthExact = true; } catch { /* model state optional */ }
                    try { (inst as any).onPWM?.(pinId, { boardPin: `GPIO${pin}`, frequencyHz: hz, dutyCycle: duty, pulseUs, periodUs, isHigh: duty > 0 }); } catch { /* one model never breaks a tick */ }
                    try { (inst as any).onPWMSignal?.(pinId, hz, duty, pulseUs); } catch { /* ditto */ }
                }
            }
        } catch { /* PWM translator never breaks a tick */ }
    }

    private makeEngine() {
        const self = this;
        return {
            async loadFirmware(firmware: string, _boardType: string): Promise<void> {
                // Both fetches are plain public assets, not JS imports: the
                // engine's only runtime module is the WASM itself.
                const cfg = self.cfg;
                const [wasmRes, romRes] = await Promise.all([
                    fetch(WASM_URL),
                    fetch(cfg.romUrl),
                ]);
                if (!wasmRes.ok) throw new Error(`[Esp32ScRunner] WASM ${WASM_URL}: HTTP ${wasmRes.status}`);
                const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
                const dec = new TextDecoder();
                const hostLog = (p: number, n: number) => {
                    try {
                        const line = dec.decode(new Uint8Array(self.w.memory.buffer, p, n));
                        if (self.logs.length < 64) self.logs.push(line);
                    } catch { /* log never breaks boot */ }
                };
                const { instance } = await WebAssembly.instantiate(wasmBytes, {
                    env: { ...self.jit.imports, host_log: hostLog },
                });
                self.w = instance.exports;
                self.jit.attach(self.w);
                // Board arg comes from the chip proof: classic 'esp32',
                // S3 'none' (bare module), C3 'esp32c3', C6 'esp32c6',
                // C5 'esp32c5', S31 'esp32s31', P4 'esp32p4'. All chips
                // incl. S31/C5 use esp32sim_new_bridge on the pinned
                // bridge (5e0dabd7 accepts 'esp32s31', probed non-null
                // 2026-12-13; console mask=2 is engine-set) — except P4
                // on pin a4f5f315, which needs the plain-factory
                // fallback below. wireBusBridges() then attaches host
                // devices for every bridged chip, S31 too.
                // Opt-in board attrs (default-off, no call when absent):
                // psramMb overrides the chip's PSRAM backing size in MiB
                // (classic engine accepts 0|4, others any 0..16); camBoard
                // selects the S3 waveshare-cam engine board (OV5640 SCCB +
                // DVP) instead of the bare 'none' board.
                const boardAttrs: any = self.compAttrById.get(self.boardId) || {};
                let boardArg = cfg.board;
                let psramMb = cfg.psramMb;
                const psramAttr = parseInt(String(boardAttrs.psramMb ?? ''), 10);
                if (Number.isFinite(psramAttr) && psramAttr >= 0 && psramAttr <= 16) psramMb = psramAttr;
                if (self.chip === 'esp32s3' && String(boardAttrs.camBoard || '').trim() === 'waveshare-cam') {
                    boardArg = 'waveshare-cam';
                }
                self.emu = Number(self.withText(boardArg, (p, n) => (
                    self.w.esp32sim_new_bridge(p, n, cfg.flashMb, psramMb)
                ))) || 0;
                // ESP32-P4 on the pinned bridge only: a4f5f315's
                // new_bridge allowlist predates engine 56ad4bd8 and
                // refuses every P4 name (probed 2026-12-14: null for
                // esp32p4/p4/rev3/lcd35, while plain esp32sim_new
                // constructs at 360 MHz and boots). Fall back to the
                // plain factory for this chip alone; bridgeLive=false
                // keeps wireBusBridges/tickBridge off a machine with no
                // host bridge attached (probed plain: bridge_gpio_get
                // -1, bridge_i2c_set rc=1). Retires itself on a repin
                // past 56ad4bd8, where new_bridge succeeds first try.
                self.bridgeLive = true;
                if (!self.emu && self.chip === 'esp32p4' && typeof self.w.esp32sim_new === 'function') {
                    self.emu = Number(self.withText(boardArg, (p, n) => (
                        self.w.esp32sim_new(p, n, cfg.flashMb, psramMb)
                    ))) || 0;
                    if (self.emu) self.bridgeLive = false;
                }
                if (!self.emu) {
                    console.error('[Esp32ScRunner] esp32sim_new failed:', self.logs.slice(-6));
                    return;
                }
                self.i2sFed = 0;
                self.jitStatsLogged = false;
                try { self.w.esp32sim_set_jit(self.emu, 1); } catch { /* JIT optional */ }
                // Optional console-source choice (both default): stop ROM/USB mirror doubles.
                try {
                    const cAttr = String((self.compAttrById.get(self.boardId) || {}).console || '').trim();
                    const cMode = ({ both: 0, uart0: 1, usb: 2 } as Record<string, number>)[cAttr];
                    if (cMode !== undefined && typeof self.w.esp32sim_set_console === 'function') self.w.esp32sim_set_console(self.emu, cMode);
                } catch { /* console choice never breaks boot */ }
                // Attach host I2C/SPI devices before the first instruction.
                self.wireBusBridges();
                // Opt-in unified gateway: no socket, no poll and no extra
                // WASM call at all when the board attrs do not request it.
                try { self.startGateway(); } catch { /* net never breaks boot */ }
                try { self.startThread(); } catch { /* thread never breaks boot */ }
                // Opt-in CAN / RADIUS / USB-host relays. Each is a no-op (no
                // socket, no ABI call) unless its board attrs ask for it.
                // RADIUS runs after startGateway so an enterprise AP exists.
                try { self.startCan(); } catch { /* can never breaks boot */ }
                try { self.startRadius(); } catch { /* radius never breaks boot */ }
                try { self.startUsb(); } catch { /* usb never breaks boot */ }
                // Mask ROM ELF (kind 0). C5 only: skip the .eh_frame PT_LOAD
                // at vaddr 0 the shared engine loader rejects (see
                // skipC5EhFrameLoad); every other chip loads its ROM as-is.
                if (romRes.ok) {
                    const rom0 = new Uint8Array(await romRes.arrayBuffer());
                    const rom = self.chip === 'esp32c5' ? skipC5EhFrameLoad(rom0) : rom0;
                    self.withBytes(rom, (p, n) => self.w.esp32sim_load(self.emu, 0, p, n));
                } else {
                    console.error(`[Esp32ScRunner] ROM ${cfg.romUrl}: HTTP ${romRes.status}`);
                }
                // Whole flash image (kind 5) from the backend's merged bin, or a
                // FIXEDBIN: URL (curated image, same sentinel as the other runners).
                let fw = String(firmware || '').trim();
                let fixedBytes: Uint8Array | null = null;
                if (fw.startsWith('FIXEDBIN:')) {
                    const url = fw.slice('FIXEDBIN:'.length).trim();
                    try {
                        const res = await fetch(url);
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        fixedBytes = new Uint8Array(await res.arrayBuffer());
                    } catch (e) {
                        console.warn('[Esp32ScRunner] FIXEDBIN fetch failed', url, String(e));
                    }
                    fw = '';
                }
                const s = fw;
                self.isMicroPython = false;
                if (s || fixedBytes) {
                    let img: Uint8Array | null = null;
                    if (fixedBytes) {
                        const flashSize = cfg.flashMb * 1024 * 1024;
                        img = new Uint8Array(flashSize).fill(0xff);
                        img.set(fixedBytes.subarray(0, flashSize), 0);
                    } else if (s.startsWith(':')) {
                        img = intelHexToU8(s, cfg.flashMb * 1024 * 1024);
                    } else {
                        const raw = s.startsWith('UF2BASE64:') || s.startsWith('ELFBASE64:')
                            ? s.slice(s.indexOf(':') + 1) : s;
                        try {
                            const bin = b64ToU8(raw);
                            const flashSize = cfg.flashMb * 1024 * 1024;
                            img = new Uint8Array(flashSize).fill(0xff);
                            img.set(bin.subarray(0, flashSize), 0);
                        } catch { /* boot ROM only */ }
                    }
                    if (img) self.withBytes(img, (p, n) => self.w.esp32sim_load(self.emu, 5, p, n));
                } else if (self.pyScript.trim() && (self.chip === 'esp32' || self.chip === 'esp32cam')) {
                    // esp32cam is the same classic LX6 + 4MB flash image contract
                    // (MP bin at 0x1000); excluding it booted blank flash and the
                    // ROM reported `invalid header: 0xffffffff` in a loop.
                    try {
                        const mpRes = await fetch(MICROPYTHON_BASE_URL);
                        if (!mpRes.ok) throw new Error(`HTTP ${mpRes.status}`);
                        const mpBytes = new Uint8Array(await mpRes.arrayBuffer());
                        const flashSize = cfg.flashMb * 1024 * 1024;
                        const img = new Uint8Array(flashSize).fill(0xff);
                        img.set(mpBytes.subarray(0, Math.max(0, flashSize - 0x1000)), 0x1000);
                        self.withBytes(img, (p, n) => self.w.esp32sim_load(self.emu, 5, p, n));
                        self.isMicroPython = true;
                        self.pyPromptSeen = false;
                        self.pyUartTail = '';
                        self.pyPendingLines = [];
                        self.pyQueue = '';
                        self.pyQueuePos = 0;
                        self.pyWaitingPrompt = false;
                        self.pyInjectAttempts = 0;
                    } catch (e) {
                        console.warn('[Esp32ScRunner] MicroPython fetch failed', String(e));
                    }
                }
                // ESP32-CAM host still (kind 7, BMP/PPM or baseline JPEG):
                // the ai-thinker-cam board model's OV2640/DVP path needs a
                // host image before boot; absent one it delivers black
                // frames. Non-cam chips pay no call at all.
                const camStillWanted = self.chip === 'esp32cam'
                    || (self.chip === 'esp32s3' && String(boardAttrs.camBoard || '').trim() === 'waveshare-cam');
                if (camStillWanted) {
                    try {
                        const still = self.makeCamStillPpm();
                        const rc = self.withBytes(still, (p, n) => Number(self.w.esp32sim_load(self.emu, 7, p, n)));
                        console.log('[Esp32ScRunner] camera still', JSON.stringify({ rc, bytes: still.length }));
                    } catch { /* camera still never breaks boot */ }
                }
                // Opt-in SDMMC card image (board attr sdcard:1, S3 only):
                // engine load kind 8 attaches an SdCard (MemStore) to the
                // S3 SDMMC host; the card answers on the slot whose clock
                // the firmware routes through the GPIO matrix. Default-off:
                // no allocation and no ABI call when the attr is absent.
                if (self.chip === 'esp32s3' && truthyBoardAttr(boardAttrs.sdcard)) {
                    try {
                        const img = new Uint8Array(8 * 1024 * 1024);
                        const rc = self.withBytes(img, (p, n) => Number(self.w.esp32sim_load(self.emu, 8, p, n)));
                        console.log('[Esp32ScRunner] sdmmc card image', JSON.stringify({ rc, bytes: img.length }));
                    } catch { /* sdmmc image never breaks boot */ }
                }
                // BLE hooks must be installed before boot; default-off path adds
                // no fetch and no ABI call at all.
                try { await self.startBle(); } catch (e) { console.warn('[Esp32ScRunner] BLE setup', String(e)); }
                self.bootRc = Number(self.w.esp32sim_boot(self.emu, 0)) || 0;
                self.bootAt = Date.now();
                try { self.insnsAtBoot = Number(self.w.esp32sim_insns(self.emu)) || 0; } catch { self.insnsAtBoot = 0; }
                self.drainOut();
                if (self.isMicroPython) self.pumpPythonInject();
                console.log(`[Esp32ScRunner] boot rc=${self.bootRc} chip=${JSON.stringify(self.boards)} logs=${JSON.stringify(self.logs.slice(-3))}`);
                try { self.logJitStatsOnce(); } catch { /* telemetry never breaks boot */ }
            },

            stepBudget(budget: number): number {
                const w = self.w;
                if (!w || !self.emu) return 0;
                let want = Math.max(0, Math.min(4_000_000, Math.floor(budget)));
                let ran = 0;
                // Cycle-accurate responder scheduling (_scheduleBoardCycles:
                // DHT22/OneWire/HC-SR04/IR). Targets live in simCycleCount
                // space, which base only advances after stepBudget returns, so
                // track intra-budget spent here, expose it via schedCursor (so
                // mid-budget schedules absolute-date correctly), cap each slice
                // at the next due target, and drain due pin drives at the exact
                // slice boundary. Mirrors pico-runner fine-slicing.
                const schedBase = self.simCycleCount;
                let spent = 0;
                try { (self as any).schedCursor = 0; } catch { /* ignore */ }
                // Fine-slice gate (presence, not current activity — pico
                // fineReplayWanted parity): DS18B20/DHT22 models are IDLE
                // between transactions, exactly when the next reset/wake
                // edge must be delivered inside the guest's sample window.
                // With only the schedQueue gate below, the first edge of
                // every transaction arrives inside a coarse 1M-cycle slice
                // and tickBridge delivers it at slice end (~ms late);
                // model scheduleAt(stamp, +30us) then clamps to delay 0 at
                // slice-end 'now', after the guest already sampled — the
                // browser OW_NOPRESENCE loop (stamps correct: lowUs=509)
                // and DHT22 no-ACK. Cap slices fine whenever such an
                // endpoint is wired, queue or not.
                let fineWanted = false;
                try {
                    for (const inst of self.instances.values()) {
                        if (typeof (inst as any)?.onOneWireReset === 'function'
                            || typeof (inst as any)?.onOnewireReset === 'function'
                            || typeof (inst as any)?.onOneWireWriteBit === 'function'
                            || typeof (inst as any)?.onOneWireSlot === 'function'
                            || typeof (inst as any)?.onPulseLow === 'function'
                            || typeof (inst as any)?.onDigitalPulseLow === 'function'
                            || typeof (inst as any)?.isTransactionActive === 'function') { fineWanted = true; break; }
                    }
                } catch { /* gate failure keeps coarse slices */ }
                // Bounded slices: esp32sim_run takes a u32 cycle count and the
                // proven harnesses use 1 M per call (pacing.mjs cap).
                while (want > 0 && !self.runRc) {
                    // SPI-bridged runs also take micro-slices: replies are
                    // exchanged between slices, so a 1M-cycle slice lets the
                    // guest exhaust its poll timeouts on stale/empty replies
                    // (live-verified: ESP32 SD-SPI CMD0/CMD17 never landed).
                    const maxSlice0 = (self.spiDcEntries.length > 0 || self.spiBridge) ? 8_000 : RUN_SLICE;
                    let maxSlice = maxSlice0;
                    try { if (fineWanted || self.nextScheduledTarget() !== null) maxSlice = Math.min(maxSlice0, 2_000); } catch { /* ignore */ }
                    let slice = Math.min(maxSlice, want);
                    try { self.drainDueAt(schedBase + spent); } catch { /* ignore */ }
                    try {
                        const nxt = self.nextScheduledTarget();
                        if (nxt !== null && nxt > schedBase + spent) slice = Math.min(slice, nxt - (schedBase + spent));
                    } catch { /* ignore */ }
                    if (slice < 1) slice = 1;
                    try { self.runRc = Number(w.esp32sim_run(self.emu, slice, Date.now())) || 0; }
                    catch { self.runRc = 1; break; }
                    spent += slice;
                    ran += slice;
                    want -= slice;
                    try { (self as any).schedCursor = spent; } catch { /* ignore */ }
                    // Drain guest GPIO edges every slice: bitbang receivers
                    // (TM1637) lose bursts to per-frame level polling, and
                    // responder logics must see start edges this slice so their
                    // scheduled replies date from the right cycle.
                    try { self.tickBridge(); } catch { /* ignore */ }
                    try { self.drainDueAt(schedBase + spent); } catch { /* ignore */ }
                }
                try { (self as any).schedCursor = 0; } catch { /* ignore */ }
                self.drainOut();
                if (self.isMicroPython) self.pumpPythonInject();
                // Frame relay pump runs only when a gateway was configured.
                if (self.netLink) { try { self.pumpGateway(); } catch { /* net never breaks a tick */ } }
                // H4 packets only exist when forwarding is opt-in; the built-in
                // controller path pays nothing here.
                self.pumpBleHci();
                if (self.threadEnabled) { try { self.pumpThread(); } catch { /* thread never breaks a tick */ } }
                if (self.canEnabled || self.canPeerEnabled) { try { self.pumpCan(); } catch { /* can never breaks a tick */ } }
                if (self.radiusEnabled) { try { self.pumpRadius(); } catch { /* radius never breaks a tick */ } }
                if (self.usbEnabled) { try { self.pumpUsb(); } catch { /* usb never breaks a tick */ } }
                return ran;
            },

            drainUartOut(): number[] {
                self.drainOut();
                if (self.isMicroPython) self.pumpPythonInject();
                const out = self.txQueue;
                self.txQueue = [];
                return out;
            },

            injectUartByte(value: number, _source?: string): void {
                // Documented esp32sim input path (web-ui.md): UART0 line.
                if (!self.w || !self.emu) return;
                try {
                    const line = JSON.stringify({ t: 'serial', line: String.fromCharCode(value & 0xff), src: 'uart0' });
                    self.withText(line, (p, n) => self.w.esp32sim_in_text(self.emu, p, n));
                } catch { /* input never breaks the tick */ }
            },

            getPc(): number { return 0; },  // esp32sim has no PC export

            /** Firmware-driven GPIO output via esp32sim_bridge_gpio_get:
             *  bit 0 input, 1 output latch, 2 output-enable. */
            sampleGpioOut(pinId: string): { level: number; driving: boolean } | null {
                const pin = self.pinNumber(pinId);
                if (!self.w || !self.emu || pin < 0 || pin > 255) return null;
                try {
                    const s = Number(self.w.esp32sim_bridge_gpio_get(self.emu, pin));
                    if (s < 0) return null;
                    return { level: (s & 2) !== 0 ? 1 : 0, driving: (s & 4) !== 0 };
                } catch { return null; }
            },

            /** Host component (button/sensor) drives a board input through the bridge. */
            setGpioInput(pinId: string, high: boolean): void {
                const pin = self.pinNumber(pinId);
                if (!self.w || !self.emu || pin < 0 || pin > 255) return;
                // A host I2C slave's SDA/SCL pins are inputs on the host side:
                // their idle 0 V is not a drive. Keep the guest's input HIGH
                // (open-drain pull-up) so the classic I2C controller enables.
                const level = self.i2cBusPins.has(pin) ? true : high;
                try { self.w.esp32sim_bridge_gpio_set(self.emu, pin, level ? 1 : 0); } catch { /* ignore */ }
            },

            /** ADC observation (volts) from the engine's last conversion. */
            readAnalog(ref: string): number {
                const pin = self.adcGpio(ref);
                if (!self.w || !self.emu || pin < 0) return NaN;
                try {
                    const o = Number(self.w.esp32sim_bridge_adc_get(self.emu, pin));
                    return o > 0xffff_ffff_ffff_ffff ? NaN : ((o & 0xffff) / 4095) * 3.3;
                } catch { return NaN; }
            },

            /** Routed PWM snapshot for a host actuator model (Hz, duty 0..65535). */
            pwmSnapshot(pinId: string): { hz: number; duty: number } | null {
                const pin = self.pinNumber(pinId);
                if (!self.w || !self.emu || pin < 0) return null;
                try {
                    const hz = Number(self.w.esp32sim_bridge_pwm_hz(self.emu, pin));
                    const duty = Number(self.w.esp32sim_bridge_pwm_duty(self.emu, pin));
                    return hz >= 0 && duty <= 0xffff ? { hz, duty } : null;
                } catch { return null; }
            },

            /** Stereo i16le PCM frames into an I2S input port. */
            i2sPcm(port: number, frames: Uint8Array): number {
                if (!self.w || !self.emu) return 0;
                let accepted = 0;
                self.withBytes(frames, (p, n) => {
                    const r = Number(self.w.esp32sim_bridge_i2s_pcm(self.emu, port, p, n));
                    if (Number.isFinite(r) && r !== 0xffff_ffff) { accepted = r; self.bridgeStats.pcmFrames += r; }
                });
                return accepted;
            },

            /** Called by ArmRunnerBase after component models update. */
            tickEnd(): void { self.tickBridge(); },

            isHalted(): boolean { return self.runRc !== 0; },

            close(): void {
                self.stopGateway();
                self.stopThread();
                self.stopCan();
                self.stopRadius();
                self.stopUsb();
                try { self.bleHciRelay(''); } catch { /* ignore */ }
                if (self.w && self.emu) {
                    try { self.w.esp32sim_delete(self.emu); } catch { /* ignore */ }
                }
                self.emu = 0;
                self.w = null;
            },

            resetEngine(): void {
                self.stopGateway();
                self.stopThread();
                self.stopCan();
                self.stopRadius();
                self.stopUsb();
                // Full reset: delete + recreate the machine with the same ROM
                // and firmware payload is handled by the worker restart path;
                // here report honestly instead of faking a reset vector.
                console.warn('[Esp32ScRunner] resetEngine: engine restart unsupported (reload board to reset)');
            },
        };
    }

    /** Boot diagnostics used by the A/B spec's console log (worker-side read). */
    public diag(): Record<string, any> {
        let cycles = 0, insns = 0;
        try { cycles = Number(this.w?.esp32sim_cycles?.(this.emu)) || 0; } catch { cycles = 0; }
        try { insns = Number(this.w?.esp32sim_insns?.(this.emu)) || 0; } catch { insns = 0; }
        return {
            chip: this.boards[0]?.chip || this.chip,
            bootRc: this.bootRc,
            runRc: this.runRc,
            bootWallMs: this.bootAt ? Date.now() - this.bootAt : null,
            engineChip: this.chip,
            boardArg: this.cfg.board,
            guestMs: cycles / (this.cfg.cpuHz / 1000),
            guestWallRatio: this.bootAt ? (cycles / (this.cfg.cpuHz / 1000)) / Math.max(1, Date.now() - this.bootAt) : null,
            cycles,
            insns,
            insnsAtBoot: this.insnsAtBoot,
            txQueued: this.txQueue.length,
            outMessages: this.outMessages,
            jit: { ...this.jit.stats },
            bridge: { ...this.bridgeStats, i2c: !!this.i2cBridge, spi: !!this.spiBridge },
            gateway: { enabled: !!this.netLink, up: this.netUp, ip: this.netIp, room: this.netRoom,
                       url: this.netLink?.url || '', framesOut: this.netFramesOut, framesIn: this.netFramesIn,
                       apClaim: this.netApClaimToken },
            thread: { enabled: this.threadEnabled, up: this.threadUp, url: this.threadUrl, room: this.threadRoom,
                      framesOut: this.threadOut, framesIn: this.threadIn, rejects: this.threadRejects,
                      pendingSet: this.threadPendingSet, pendingClear: this.threadPendingClear,
                      pendingRejects: this.threadPendingRejects,
                      pendingLastRc: this.threadPendingLastRc,
                      pendingLastAddr: this.threadPendingLastAddr,
                      pendingLastPending: this.threadPendingLastPending },
            can: { enabled: this.canEnabled, up: this.canUp, url: this.canUrl, room: this.canRoom,
                   ctrl: this.canCtrlDefault,
                   framesOut: this.canFramesOut, framesIn: this.canFramesIn, rejects: this.canRejects,
                   peerEnabled: this.canPeerEnabled, peerInjects: this.canPeerInjects,
                   last: this.canLast },
            usb: { enabled: this.usbEnabled, attached: this.usbAttached, enumerated: this.usbEnumerated,
                   state: this.usbState, attachRc: this.usbAttachRc,
                   vid: this.usbVid, pid: this.usbPid, mps0: this.usbMps0,
                   port: this.usbPortStatus, config: this.usbConfigValue,
                   cdcCommIface: this.usbCdcCommIface, cdcInEp: this.usbCdcInEp, cdcOutEp: this.usbCdcOutEp,
                   control: this.usbControl, bulkOut: this.usbBulkOut, bulkIn: this.usbBulkIn,
                   bulkInBytes: this.usbBulkInBytes, rejects: this.usbRejects,
                   echoSent: this.usbEchoSent, scriptLines: this.usbScriptLines,
                   lines: this.usbLines.slice(-12), last: this.usbLast },
            radius: { enabled: this.radiusEnabled, up: this.radiusUp, url: this.radiusUrl, room: this.radiusRoom,
                      enableRc: this.radiusEnableRc,
                      eapOut: this.radiusEapOut, eapIn: this.radiusEapIn, pmkIn: this.radiusPmkIn,
                      rejects: this.radiusRejects, last: this.radiusLast },
            ble: { enabled: this.bleEnabled, elfRc: this.bleElfRc, nearbyRc: this.bleNearbyRc,
                   forward: this.bleForwardState, forwardRc: this.bleForwardRc,
                   connect: this.bleConnectCmd, connectRc: this.bleConnectRc,
                   relay: this.bleRelayState, relayUrl: this.bleRelayUrl,
                   hciTx: this.bleHciTxCount, hciRx: this.bleHciRxCount, hciRejects: this.bleHciRxRejects,
                   lines: this.bleLines.slice(-12) },
            logs: this.logs.slice(-6),
        };
    }
}

// Keep the importEngine resolution point warm for the future npm flip: there
// is no JS glue today (the WASM is fetched directly), but routing the
// stub specifier through importEngine documents the package path the staged
// bytes stand in for. Never used on the boot path.
void importEngine;
