import assert from 'node:assert/strict';
import { describe, test } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(here, '../../..');

const BUNDLE = path.join(frontendRoot, 'src/wasm/autowiring');
const EMU_COMPONENTS = path.join(frontendRoot, '../openhw-studio-emulator/src/components');

const emuPresent = fs.existsSync(EMU_COMPONENTS);

async function loadEngine() {
  const mod = await import(path.join(BUNDLE, 'openhw_studio_autowiring_engine.js'));
  const bytes = fs.readFileSync(path.join(BUNDLE, 'openhw_studio_autowiring_engine_bg.wasm'));
  await (mod.default || mod)({ module_or_path: bytes });
  return mod;
}

// The component directory name does not always match the manifest type
// ("ESP32" vs "openhw-esp32"), so index the manifests by type.
let manifestIndex = null;
function manifestOf(kind) {
  if (!manifestIndex) {
    manifestIndex = new Map();
    for (const dir of fs.readdirSync(EMU_COMPONENTS)) {
      const mp = path.join(EMU_COMPONENTS, dir, 'manifest.json');
      if (!fs.existsSync(mp)) continue;
      try {
        const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
        if (m && m.type) manifestIndex.set(m.type, m);
      } catch {
        /* unreadable manifest */
      }
    }
  }
  const m = manifestIndex.get(kind);
  if (!m) throw new Error(`no manifest for type ${kind}`);
  return m;
}

function pinsOf(m) {
  return (m.pins || []).map((p) =>
    typeof p === 'string'
      ? { id: p, type: '', x: 0, y: 0, signals: null }
      : { id: p.id, type: p.type || '', x: p.x || 0, y: p.y || 0, signals: p.signals || null },
  );
}

/**
 * Drive the engine exactly like the frontend worker does: ingest the board
 * and the component, then ask for an autonomous setup.
 */
function wireUp(engine, boardKind, compKind) {
  engine.reset();
  const boardManifest = manifestOf(boardKind);
  const compManifest = manifestOf(compKind);
  engine.ingestComponent('board1', boardKind, 0, 0, 100, 100, pinsOf(boardManifest));
  engine.ingestComponent('comp1', compManifest.type, 200, 0, 40, 40, pinsOf(compManifest));
  const newComp = { id: 'comp1', type: compManifest.type, x: 200, y: 0, w: 40, h: 40, attrs: {} };
  const plan = engine.generateAutonomousSetup(newComp, compManifest, 'board1', [], false, false);
  return { plan, boardManifest };
}

describe.skipIf(!emuPresent)('autowiring engine wiring (bundled wasm)', () => {
  const cases = [
    ['openhw-arduino-uno', 'openhw-dht22'],
    ['openhw-arduino-mega', 'openhw-dht22'],
    ['openhw-arduino-nano', 'openhw-dht22'],
    ['openhw-pico', 'openhw-dht22'],
    ['openhw-pico-w', 'openhw-dht22'],
    ['openhw-pico-2', 'openhw-dht22'],
    ['openhw-esp32', 'openhw-dht22'],
    ['openhw-esp32-cam', 'openhw-dht22'],
    ['openhw-stm32-bluepill', 'openhw-dht22'],
    ['openhw-stm32f4', 'openhw-dht22'],
    ['openhw-stm32f407ve', 'openhw-dht22'],
    ['openhw-microbit-v2', 'openhw-dht22'],
    ['openhw-8086', 'openhw-dht22'],
    ['openhw-arduino-uno', 'openhw-mq2-gas-sensor'],
    // Manifest-driven families added for the esp32sim host bridge and the
    // Raspberry Pi peripheral models (rp4b is the Linux guest-bus twin).
    ['openhw-esp32s3', 'openhw-dht22'],
    ['openhw-esp32c3', 'openhw-dht22'],
    ['openhw-esp32c6', 'openhw-dht22'],
    // New board shells (unified component API v1): each must wire only to
    // pins present on its own manifest.
    ['openhw-esp32c61', 'openhw-dht22'],
    ['openhw-esp32h2', 'openhw-dht22'],
    ['openhw-esp32s31', 'openhw-dht22'],
    ['openhw-esp32p4', 'openhw-dht22'],
    ['openhw-esp32mosaico', 'openhw-dht22'],
    ['openhw-pi3', 'openhw-dht22'],
    ['openhw-rp4a', 'openhw-dht22'],
    ['openhw-rp4b', 'openhw-dht22'],
    ['openhw-pi5', 'openhw-dht22'],
  ];

  test('every wire lands on a pin the board actually has', async () => {
    const engine = await loadEngine();
    for (const [boardKind, compKind] of cases) {
      const { plan, boardManifest } = wireUp(engine, boardKind, compKind);
      assert.notEqual(typeof plan, 'string', `${boardKind} + ${compKind}: ${plan}`);
      const boardPins = new Set(pinsOf(boardManifest).map((p) => p.id));
      const dangling = (plan.added_wires || [])
        .map((w) => String(w.to))
        .filter((to) => to.startsWith('board1:'))
        .map((to) => to.slice('board1:'.length))
        .filter((pin) => !boardPins.has(pin));
      assert.deepEqual(
        dangling,
        [],
        `${boardKind} + ${compKind}: engine wired pins the board does not have`,
      );
    }
  });

  test('the signal pin is wired on every board (no silent "CRITICAL" skip)', async () => {
    const engine = await loadEngine();
    for (const [boardKind, compKind] of cases) {
      const { plan } = wireUp(engine, boardKind, compKind);
      assert.notEqual(typeof plan, 'string', `${boardKind} + ${compKind}: ${plan}`);
      const critical = (plan.reasoning || []).filter((r) => String(r).startsWith('CRITICAL'));
      assert.deepEqual(
        critical,
        [],
        `${boardKind} + ${compKind}: engine reported a critical wiring failure`,
      );
      const signalWires = (plan.added_wires || []).filter((w) => String(w.from).startsWith('comp1:'));
      assert.ok(
        signalWires.length >= 2,
        `${boardKind} + ${compKind}: expected at least power + signal wires, got ${signalWires.length}`,
      );
    }
  });

  // Board families whose compiled-in pin table differs from the classic
  // defaults. Every expected pin below is a manifest pin AND a runner-bridge
  // pin (esp32sim-chips.spec.js / rpi-boards.spec.js host-truth cells).
  const BOARD_FAMILIES = [
    {
      board: 'openhw-esp32s3', family: 'esp32s3',
      pins: { led: '5', sda: '6', scl: '7', sck: '12', mosi: '14', cs: '15', adc: '2' },
      bus: { i2c: 0, spi: 0 },
    },
    {
      board: 'openhw-esp32c3', family: 'esp32c3',
      pins: { led: '5', sda: '6', scl: '7', sck: '12', mosi: '14', cs: '15', adc: '2' },
      bus: { i2c: 0, spi: 0 },
    },
    {
      board: 'openhw-esp32c6', family: 'esp32c6',
      pins: { led: '5', sda: '6', scl: '7', sck: '12', mosi: '14', cs: '15', adc: '2' },
      bus: { i2c: 0, spi: 0 },
    },
    {
      board: 'openhw-pi3', family: 'pi3',
      pins: { led: '17', sda: '2', scl: '3', sck: '18', mosi: '19', cs: '21', adc: '5' },
      bus: { i2c: 1, spi: 0 },
    },
    {
      board: 'openhw-rp4a', family: 'rp4a',
      pins: { led: '17', sda: '2', scl: '3', sck: '18', mosi: '19', cs: '21', adc: '5' },
      bus: { i2c: 1, spi: 0 },
    },
    {
      board: 'openhw-rp4b', family: 'rp4b', // same BCM map, Linux guest bus
      pins: { led: '17', sda: '2', scl: '3', sck: '18', mosi: '19', cs: '21', adc: '5' },
      bus: { i2c: 1, spi: 0 },
    },
    {
      board: 'openhw-pi5', family: 'pi5',
      pins: { led: '17', sda: '2', scl: '3', sck: '18', mosi: '19', cs: '21', adc: '5' },
      bus: { i2c: 1, spi: 0 },
    },
  ];

  const PLAN_COMPONENTS = [
    ['led1', 'openhw-led'],
    ['oled1', 'openhw-ssd1306-oled'],
    ['mx1', 'openhw-max7219'],
    ['pot1', 'openhw-potentiometer'],
  ];

  function boardPinsUsed(plan) {
    return new Set(
      (plan.added_wires || [])
        .map((w) => String(w.to || ''))
        .filter((to) => to.startsWith('board1:'))
        .map((to) => to.slice('board1:'.length)),
    );
  }

  test('board-family pin lookups: bus triples and roles drive the wires', async () => {
    const engine = await loadEngine();
    for (const { board, pins } of BOARD_FAMILIES) {
      const used = new Set();
      const reasoning = [];
      for (const [id, type] of PLAN_COMPONENTS) {
        engine.reset();
        const bm = manifestOf(board);
        engine.ingestComponent('board1', board, 0, 0, 100, 100, pinsOf(bm));
        const cm = manifestOf(type);
        engine.ingestComponent(id, type, 200, 0, 40, 40, pinsOf(cm));
        const plan = engine.generateAutonomousSetup(
          { id, type, x: 200, y: 0, w: 40, h: 40, attrs: {} },
          cm, 'board1', [], false, false,
        );
        assert.notEqual(typeof plan, 'string', `${board} + ${type}: ${plan}`);
        for (const p of boardPinsUsed(plan)) used.add(p);
        reasoning.push(...(plan.reasoning || []));
      }
      for (const [role, pin] of Object.entries(pins)) {
        assert.ok(used.has(pin), `${board}: ${role} pin ${pin} not used by AutoWire (got ${[...used].join(',')})`);
      }
      // ground and the 3V3 rail must be real manifest pins as well
      const boardPinIds = new Set(pinsOf(manifestOf(board)).map((p) => p.id));
      for (const pin of used) assert.ok(boardPinIds.has(pin), `${board}: wired pin ${pin} is not on the board`);
      assert.ok(
        reasoning.some((r) => /Strict Routing: Assigned I2C hardware/.test(String(r))),
        `${board}: no I2C bus routing reason`,
      );
      assert.ok(
        reasoning.some((r) => /Strict Routing: Assigned SPI hardware/.test(String(r))),
        `${board}: no SPI bus routing reason`,
      );
    }
  });

  test('board-family aliases map Arduino conventions to the host board pin', async () => {
    const engine = await loadEngine();
    for (const { board, pins, bus } of BOARD_FAMILIES) {
      // LED_BUILTIN alias: the LED manifest asks for Arduino pin 13, but
      // AutoWire must land on the board's real host LED pin.
      engine.reset();
      const bm = manifestOf(board);
      const cm = manifestOf('openhw-led');
      engine.ingestComponent('board1', board, 0, 0, 100, 100, pinsOf(bm));
      engine.ingestComponent('comp1', 'openhw-led', 200, 0, 40, 40, pinsOf(cm));
      const plan = engine.generateAutonomousSetup(
        { id: 'comp1', type: 'openhw-led', x: 200, y: 0, w: 40, h: 40, attrs: {} },
        cm, 'board1', [], false, false,
      );
      assert.ok(boardPinsUsed(plan).has(pins.led), `${board}: LED_BUILTIN alias did not reach ${pins.led}`);

      // Bus instance index is visible in the reasoning string; Pi boards
      // use SMBus(1) while the esp32sim chips use bus 0.
      engine.reset();
      const om = manifestOf('openhw-ssd1306-oled');
      engine.ingestComponent('board1', board, 0, 0, 100, 100, pinsOf(bm));
      engine.ingestComponent('comp1', 'openhw-ssd1306-oled', 200, 0, 40, 40, pinsOf(om));
      const oledPlan = engine.generateAutonomousSetup(
        { id: 'comp1', type: 'openhw-ssd1306-oled', x: 200, y: 0, w: 40, h: 40, attrs: {} },
        om, 'board1', [], false, false,
      );
      assert.ok(
        (oledPlan.reasoning || []).some((r) => String(r).includes(`I2C hardware (Bus ${bus.i2c})`)),
        `${board}: expected I2C bus ${bus.i2c}`,
      );
      assert.ok(boardPinsUsed(oledPlan).has(pins.sda));
      assert.ok(boardPinsUsed(oledPlan).has(pins.scl));

      // findNearestBoard must recognise Pi boards too (board_id === '').
      assert.equal(engine.findNearestBoard(210, 0), 'board1');
    }
  });

  test('the Uno ground wire lands on a real ground pin', async () => {
    // Regression: the Uno manifest spells its grounds gnd_1..gnd_3 while
    // the engine used to wire "GND", which the board does not have.
    const engine = await loadEngine();
    const { plan, boardManifest } = wireUp(engine, 'openhw-arduino-uno', 'openhw-dht22');
    const boardPins = new Set(pinsOf(boardManifest).map((p) => p.id));
    const gndWire = (plan.added_wires || []).find((w) => String(w.from) === 'comp1:GND');
    assert.ok(gndWire, 'no ground wire was produced');
    const target = String(gndWire.to);
    if (target.startsWith('board1:')) {
      assert.ok(boardPins.has(target.slice('board1:'.length)), `dangling ground wire: ${target}`);
    }
  });
});
