// ESP-Mosaico board example circuit — FE mirror of the upstream
// esp-emulator examples/boards/mosaico/board.json wiring (plus the
// camera module's sensor, which upstream puts in the left slot as a
// separate part; see its README "Put it on a board").
//
// Two views:
//  * `upstream` — the board file verbatim (GPIO numbers on the real
//    ESP-Mosaico V1.2 / ESP32-S31). The camera sensor is NOT in the
//    upstream board.json: the firmware only looks for it after finding
//    a camera module (board type 7) in the left slot, which the
//    mosaico_interact EEPROM announces via set:type=7.
//  * `components` / `wires` — the FE canvas circuit on board type
//    openhw-esp32mosaico (esp32s31 chip, mosaico preset by type). The
//    ESP32SC board shell exposes the classic pin set only, so the
//    FE wires reuse shell GPIOs for canvas/net purposes; the exact
//    upstream nets live in `upstream.parts[].pins`. Guest delivery on
//    the real mosaico preset is engine-side (I2C0 SDA56/SCL3, QSPI
//    CO5300, DVP) — see each part's logic.ts boundary notes.
//
// Usable by tests: import { MOSAICO_BOARD_EXAMPLE } and pass
// { components, wires, code } to OpenHWE2E.setupCircuit.

export interface MosaicoExamplePart {
  id: string;
  type: string;
  role: string;
  /** Upstream board-file entry (module name + GPIO numbers). */
  upstreamPins: Record<string, number>;
  /** Extra upstream board-file fields (e.g. I2C addr decimal). */
  upstreamAddr?: number;
  attrs: Record<string, string>;
  x: number;
  y: number;
}

export const MOSAICO_BOARD_EXAMPLE = {
  boardType: 'openhw-esp32mosaico',
  upstream: {
    source: 'espressif/esp-emulator examples/boards/mosaico/board.json (+ parts/sc101iot README slot wiring)',
    parts: {
      display: { module: 'co5300.wasm', pins: { CS: 50, SCK: 42, D0: 36, D1: 51, D2: 35, D3: 9, TE: 43 } },
      touch: { module: 'cst9220.wasm', pins: { SCL: 3, SDA: 56, INT: 6 } },
      gauge: { module: 'bq27220.wasm', pins: { SCL: 3, SDA: 56 } },
      codec: { module: 'es8311.wasm', addr: 25, pins: { SCL: 3, SDA: 56, DSDIN: 52, ASDOUT: 40, PA: 45 } },
      imu: { module: 'bmi270.wasm', addr: 105, pins: { SCL: 3, SDA: 56 } },
      interact: { module: 'mosaico_interact.wasm', pins: { SCL: 1, SDA: 0, KEY_L: 13, KEY_R: 12, PIR: 4, LDR: 53 } },
      camera: {
        module: 'sc101iot.wasm',
        pins: { SIOC: 1, SIOD: 0, PCLK: 17, VSYNC: 55, HREF: 19, D0: 16, D1: 15, D2: 33, D3: 4, D4: 14, D5: 12, D6: 18, D7: 13 },
        note: 'Camera module in the left slot: put interact at SCL1/SDA0 with set:type=7, then reset the chip.',
      },
    },
  },
  parts: [
    { id: 'display1', type: 'openhw-co5300', role: 'display', upstreamPins: { CS: 50, SCK: 42, D0: 36, D1: 51, D2: 35, D3: 9, TE: 43 }, attrs: {}, x: 430, y: 80 },
    { id: 'touch1', type: 'openhw-cst9220', role: 'touch', upstreamPins: { SCL: 3, SDA: 56, INT: 6 }, attrs: {}, x: 430, y: 230 },
    { id: 'gauge1', type: 'openhw-bq27220', role: 'gauge', upstreamPins: { SCL: 3, SDA: 56 }, attrs: {}, x: 650, y: 80 },
    { id: 'codec1', type: 'openhw-es8311', role: 'codec', upstreamAddr: 25, upstreamPins: { SCL: 3, SDA: 56, DSDIN: 52, ASDOUT: 40, PA: 45 }, attrs: { address: '0x19' }, x: 650, y: 200 },
    { id: 'imu1', type: 'openhw-bmi270', role: 'imu', upstreamAddr: 105, upstreamPins: { SCL: 3, SDA: 56 }, attrs: { address: '0x69' }, x: 650, y: 320 },
    { id: 'interact1', type: 'openhw-mosaico-interact', role: 'interact', upstreamPins: { SCL: 1, SDA: 0, KEY_L: 13, KEY_R: 12, PIR: 4, LDR: 53 }, attrs: {}, x: 430, y: 350 },
    { id: 'camera1', type: 'openhw-sc101iot', role: 'camera', upstreamPins: { SIOC: 1, SIOD: 0, PCLK: 17, VSYNC: 55, HREF: 19, D0: 16, D1: 15, D2: 33, D3: 4, D4: 14, D5: 12, D6: 18, D7: 13 }, attrs: {}, x: 860, y: 200 },
  ] as MosaicoExamplePart[],
  components: [
    { id: 'board1', type: 'openhw-esp32mosaico', attrs: {}, x: 100, y: 100 },
    { id: 'display1', type: 'openhw-co5300', attrs: {}, x: 430, y: 80 },
    { id: 'touch1', type: 'openhw-cst9220', attrs: {}, x: 430, y: 230 },
    { id: 'gauge1', type: 'openhw-bq27220', attrs: {}, x: 650, y: 80 },
    { id: 'codec1', type: 'openhw-es8311', attrs: { address: '0x19' }, x: 650, y: 200 },
    { id: 'imu1', type: 'openhw-bmi270', attrs: { address: '0x69' }, x: 650, y: 320 },
    { id: 'interact1', type: 'openhw-mosaico-interact', attrs: {}, x: 430, y: 350 },
    { id: 'camera1', type: 'openhw-sc101iot', attrs: {}, x: 860, y: 200 },
  ],
  // FE canvas wires (shell pins only; upstream nets in `upstream` above).
  // Power for every part plus the shared canvas I2C/QSPI nets.
  wires: [
    { from: 'board1:3V3', to: 'display1:VCC' }, { from: 'board1:GND.1', to: 'display1:GND' },
    { from: 'board1:3V3', to: 'touch1:VCC' }, { from: 'board1:GND.1', to: 'touch1:GND' },
    { from: 'board1:3V3', to: 'gauge1:VCC' }, { from: 'board1:GND.1', to: 'gauge1:GND' },
    { from: 'board1:3V3', to: 'codec1:VCC' }, { from: 'board1:GND.1', to: 'codec1:GND' },
    { from: 'board1:3V3', to: 'imu1:VCC' }, { from: 'board1:GND.1', to: 'imu1:GND' },
    { from: 'board1:3V3', to: 'interact1:VCC' }, { from: 'board1:GND.1', to: 'interact1:GND' },
    { from: 'board1:3V3', to: 'camera1:VCC' }, { from: 'board1:GND.1', to: 'camera1:GND' },
    { from: 'board1:5', to: 'display1:CS' }, { from: 'board1:18', to: 'display1:SCK' },
    { from: 'board1:23', to: 'display1:D0' }, { from: 'board1:19', to: 'display1:D1' },
    { from: 'board1:21', to: 'display1:D2' }, { from: 'board1:22', to: 'display1:D3' },
    { from: 'board1:14', to: 'display1:TE' }, { from: 'board1:15', to: 'display1:RESET' },
    { from: 'board1:3', to: 'touch1:SCL' }, { from: 'board1:1', to: 'touch1:SDA' },
    { from: 'board1:4', to: 'touch1:INT' },
    { from: 'board1:3', to: 'gauge1:SCL' }, { from: 'board1:1', to: 'gauge1:SDA' },
    { from: 'board1:3', to: 'codec1:SCL' }, { from: 'board1:1', to: 'codec1:SDA' },
    { from: 'board1:17', to: 'codec1:DSDIN' }, { from: 'board1:16', to: 'codec1:ASDOUT' },
    { from: 'board1:13', to: 'codec1:PA' },
    { from: 'board1:3', to: 'imu1:SCL' }, { from: 'board1:1', to: 'imu1:SDA' },
    { from: 'board1:3', to: 'imu1:SDO' },
    { from: 'board1:1', to: 'interact1:SCL' }, { from: 'board1:3', to: 'interact1:SDA' },
    { from: 'board1:32', to: 'interact1:KEY_L' }, { from: 'board1:33', to: 'interact1:KEY_R' },
    { from: 'board1:34', to: 'interact1:PIR' }, { from: 'board1:35', to: 'interact1:LDR' },
    { from: 'board1:1', to: 'camera1:SIOC' }, { from: 'board1:3', to: 'camera1:SIOD' },
    { from: 'board1:25', to: 'camera1:PCLK' }, { from: 'board1:26', to: 'camera1:VSYNC' },
    { from: 'board1:27', to: 'camera1:HREF' },
    { from: 'board1:12', to: 'camera1:D0' }, { from: 'board1:2', to: 'camera1:D2' },
  ],
};
