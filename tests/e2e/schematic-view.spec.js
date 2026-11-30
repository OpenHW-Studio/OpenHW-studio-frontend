import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const emulatorComponents = path.resolve(__dirname, '../../../openhw-studio-emulator/src/components');

// Representative circuit: passives, a board, an IC and a 3-pin net.
const COMPONENTS = [
  { id: 'led1', type: 'openhw-led', x: 120, y: 120 },
  { id: 'r1', type: 'openhw-resistor', x: 300, y: 120 },
  { id: 'btn1', type: 'openhw-pushbutton', x: 460, y: 120 },
  { id: 'pi1', type: 'openhw-pi3', x: 700, y: 320 },
  { id: 'max1', type: 'openhw-max7219', x: 980, y: 320 },
];
const WIRES = [
  { from: 'led1:A', to: 'r1:p1' },
  { from: 'r1:p2', to: 'btn1:1l' },
  { from: 'btn1:1r', to: 'pi1:EN' },
  // 3-pin net — must produce junction dots.
  { from: 'pi1:GND.1', to: 'max1:GND' },
  { from: 'max1:GND', to: 'btn1:2l' },
  { from: 'pi1:3V3', to: 'max1:VCC' },
];
const CASES = [
  { id: 'led1', folder: 'openhw-led', type: 'openhw-led' },
  { id: 'r1', folder: 'openhw-resistor', type: 'openhw-resistor' },
  { id: 'btn1', folder: 'openhw-pushbutton', type: 'openhw-pushbutton' },
  { id: 'pi1', folder: 'PI3', type: 'openhw-pi3' },
  { id: 'max1', folder: 'openhw-max7219', type: 'openhw-max7219' },
];
const manifestFor = (folder) =>
  JSON.parse(fs.readFileSync(path.join(emulatorComponents, folder, 'manifest.json'), 'utf8'));

test.describe('Tool → Schematic View', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(180000);

  test('compact panel, manifest pins, Manhattan wires and export', async ({ page }) => {
    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.addInitScript(() => {
      // Correct key used by useTourLogic — keep the tour overlay out of the way.
      window.localStorage.setItem('openhw_tour_completed', 'true');
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });

    await page.goto('http://127.0.0.1:5201/simulator', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('main', { timeout: 60000 });

    // Deterministic circuit through the same local e2e hook other cells use.
    const setup = await page.evaluate(({ components, wires }) =>
      window.OpenHWE2E.setupCircuit({ components, wires, code: '' }),
    { components: COMPONENTS, wires: WIRES });
    expect(setup.ok).toBe(true);
    await page.waitForTimeout(600);

    // Tool → Schematic View
    await page.getByRole('button', { name: 'Tool', exact: true }).click();
    await page.getByText('Schematic View', { exact: true }).first().click();
    const svg = page.locator('[data-testid="schematic-svg"] svg');
    await svg.waitFor({ state: 'visible', timeout: 30000 });

    // ── 1. Compact, viewport-friendly panel at two viewport sizes ──────────
    for (const size of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      await page.waitForTimeout(150);
      const box = await page.locator('[data-testid="schematic-panel"]').boundingBox();
      expect(box).not.toBeNull();
      console.log(`[schematic] panel @ ${size.width}x${size.height}:`, JSON.stringify(box));
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height + 1);
      expect(box.width).toBeLessThanOrEqual(900);
      expect(box.height).toBeLessThanOrEqual(650);
      await expect(page.locator('[data-testid="schematic-toolbar"]')).toBeVisible();
      await expect(page.locator('[data-testid="schematic-canvas"]')).toBeVisible();
    }
    // Zoom controls change the rendered width without touching the source SVG.
    const before = await page.locator('[data-testid="schematic-svg"]').evaluate((e) => e.getBoundingClientRect().width);
    await page.locator('[data-testid="schematic-zoom-in"]').click();
    const after = await page.locator('[data-testid="schematic-svg"]').evaluate((e) => e.getBoundingClientRect().width);
    expect(after).toBeGreaterThan(before);
    await page.locator('[data-testid="schematic-zoom-reset"]').click();

    // ── 2. Every symbol: manifest pins land on the body edge, no duplicates ─
    await expect(svg.locator('g.comp')).toHaveCount(CASES.length);
    for (const c of CASES) {
      const manifest = manifestFor(c.folder);
      const group = svg.locator(`g.comp[data-symbol-type="${c.type}"]`);
      await expect(group).toHaveCount(1);
      await expect(group.locator('[data-pin]')).toHaveCount(manifest.pins.length);
      for (const pin of manifest.pins) {
        await expect(group.locator(`[data-pin="${pin.id}"]`)).toHaveCount(1);
      }
    }

    const geometry = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="schematic-svg"] svg');
      const num = (el, attr) => Number(el.getAttribute(attr));
      return [...root.querySelectorAll('rect.body-bounds')].map((rect) => {
        const id = rect.getAttribute('data-body-bounds');
        const b = { x: num(rect, 'x'), y: num(rect, 'y'), w: num(rect, 'width'), h: num(rect, 'height') };
        const pins = [...root.querySelectorAll(`circle.pin-node[data-pin-node^="${id}:"]`)].map((p) => ({
          id: p.getAttribute('data-pin-node'), x: num(p, 'cx'), y: num(p, 'cy'),
        }));
        const onEdge = pins.every((p) =>
          [Math.abs(p.x - b.x), Math.abs(p.x - (b.x + b.w)), Math.abs(p.y - b.y), Math.abs(p.y - (b.y + b.h))]
            .some((d) => d <= 0.02));
        const unique = new Set(pins.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)).size === pins.length;
        return { id, pins: pins.length, onEdge, unique };
      });
    });
    expect(geometry).toHaveLength(CASES.length);
    for (const g of geometry) {
      expect(g.onEdge, `${g.id}: all pins on body edge`).toBe(true);
      expect(g.unique, `${g.id}: no duplicate pin coordinates`).toBe(true);
      console.log(`[schematic] ${g.id}: ${g.pins} manifest pins on body edge, unique=${g.unique}`);
    }

    // ── 3. Manhattan routing proof ─────────────────────────────────────────
    const routing = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="schematic-svg"] svg');
      const num = (v) => Number(v);
      const segments = [...root.querySelectorAll('line.wire-segment')].map((l) => ({
        net: l.getAttribute('data-net'),
        x1: num(l.getAttribute('x1')), y1: num(l.getAttribute('y1')),
        x2: num(l.getAttribute('x2')), y2: num(l.getAttribute('y2')),
      }));
      const orthogonal = segments.every((s) =>
        Math.abs(s.y1 - s.y2) < 0.02 || Math.abs(s.x1 - s.x2) < 0.02);
      const pinAt = (key) => {
        const el = root.querySelector(`circle.pin-node[data-pin-node="${key}"]`);
        return el ? { x: num(el.getAttribute('cx')), y: num(el.getAttribute('cy')) } : null;
      };
      const networks = [...root.querySelectorAll('g.net')].map((g) => {
        const [startX, startY] = g.getAttribute('data-pin-start').split(',').map(num);
        const [endX, endY] = g.getAttribute('data-pin-end').split(',').map(num);
        const segs = [...g.querySelectorAll('line.wire-segment')].map((l) => ({
          x1: num(l.getAttribute('x1')), y1: num(l.getAttribute('y1')),
          x2: num(l.getAttribute('x2')), y2: num(l.getAttribute('y2')),
        }));
        const endpoints = segs.flatMap((s) => [{ x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }]);
        const touches = (p) => endpoints.some((e) => Math.abs(e.x - p.x) < 0.02 && Math.abs(e.y - p.y) < 0.02);
        return {
          net: g.getAttribute('data-net'), nodes: g.getAttribute('data-nodes'),
          start: { x: startX, y: startY }, end: { x: endX, y: endY },
          startsRoute: touches({ x: startX, y: startY }), endsRoute: touches({ x: endX, y: endY }),
        };
      });
      const bodies = [...root.querySelectorAll('rect.body-bounds')].map((r) => ({
        id: r.getAttribute('data-body-bounds'),
        x: num(r.getAttribute('x')), y: num(r.getAttribute('y')),
        w: num(r.getAttribute('width')), h: num(r.getAttribute('height')),
      }));
      const crossing = segments.flatMap((s) => bodies.filter((b) => {
        if (Math.abs(s.y1 - s.y2) < 0.02) {
          return s.y > b.y + 0.01 && s.y < b.y + b.h - 0.01 &&
            Math.max(s.x1, s.x2) > b.x + 0.01 && Math.min(s.x1, s.x2) < b.x + b.w - 0.01;
        }
        return s.x > b.x + 0.01 && s.x < b.x + b.w - 0.01 &&
          Math.max(s.y1, s.y2) > b.y + 0.01 && Math.min(s.y1, s.y2) < b.y + b.h - 0.01;
      }).map((b) => ({ net: s.net, body: b.id })));
      const junctions = [...root.querySelectorAll('circle.junction[data-junction="true"]')]
        .map((c) => ({ net: c.getAttribute('data-net'), x: num(c.getAttribute('cx')), y: num(c.getAttribute('cy')) }));
      const labels = [...root.querySelectorAll('text.net-label')].map((t) => t.getAttribute('data-net-label'));
      return { segments, orthogonal, networks, crossing, junctions, labels, pinAt: null };
    });

    expect(routing.segments.length).toBeGreaterThan(0);
    expect(routing.orthogonal, 'every wire segment is horizontal or vertical').toBe(true);
    console.log(`[schematic] ${routing.segments.length} orthogonal wire segments`);
    for (const net of routing.networks) {
      expect(net.startsRoute, `${net.net} starts at source pin coordinate`).toBe(true);
      expect(net.endsRoute, `${net.net} ends at target pin coordinate`).toBe(true);
      console.log(`[schematic] ${net.net}: ${net.nodes} start=${net.start.x},${net.start.y} end=${net.end.x},${net.end.y}`);
    }
    expect(routing.crossing, 'no wire segment passes through a component body').toEqual([]);
    expect(routing.junctions.length).toBeGreaterThan(0);
    for (const j of routing.junctions) expect(j.net).toMatch(/^N\d+$/);
    console.log(`[schematic] ${routing.junctions.length} junction dots for multi-pin nets`);
    expect(routing.labels.length).toBe(routing.networks.length);
    for (const net of routing.networks) expect(routing.labels).toContain(net.net);
    console.log(`[schematic] net labels: ${routing.labels.join(', ')}`);

    // ── 4. Export still works ──────────────────────────────────────────────
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000 }),
      page.locator('[data-testid="schematic-download-png"]').click(),
    ]);
    expect(download.suggestedFilename()).toBe('schematic.png');
    const outPath = path.join(__dirname, 'test-results', 'schematic-view.png');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await download.saveAs(outPath);
    expect(fs.statSync(outPath).size).toBeGreaterThan(1000);
    console.log(`[schematic] PNG export bytes: ${fs.statSync(outPath).size}`);

    // Ignore pre-existing canvas-layer React warnings and unrelated UI/SVG
    // component warnings (owned by another lane); pageerrors and
    // schematic-specific console errors still fail the cell.
    const ignorable = (m) =>
      /Failed to load resource|net::ERR_|favicon|ResizeObserver loop|unique "key" prop|NaN` is an invalid value|CanvasSceneLayerBase|Invalid DOM property/i.test(m);
    expect(consoleErrors.filter((m) => !ignorable(m))).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  // ── Dense multi-board proof: no body crossings, no wire-wire overlap ─────
  const DENSE_CIRCUITS = [
    {
      name: 'four boards + eight peripherals',
      components: [
        { id: 'uno', type: 'openhw-arduino-uno', x: 120, y: 260 },
        { id: 'pico', type: 'openhw-pico', x: 440, y: 260 },
        { id: 'pi', type: 'openhw-pi3', x: 760, y: 260 },
        { id: 'esp', type: 'openhw-esp32', x: 1080, y: 260 },
        { id: 'oled', type: 'openhw-ssd1306-oled', x: 160, y: 520 },
        { id: 'dht', type: 'openhw-dht22', x: 350, y: 520 },
        { id: 'lcd', type: 'openhw-lcd1602-i2c', x: 540, y: 520 },
        { id: 'ring', type: 'openhw-neopixel-ring', x: 730, y: 520 },
        { id: 'max', type: 'openhw-max7219', x: 920, y: 520 },
        { id: 'led', type: 'openhw-led', x: 1110, y: 520 },
        { id: 'r', type: 'openhw-resistor', x: 1230, y: 520 },
        { id: 'btn', type: 'openhw-pushbutton', x: 1340, y: 520 },
      ],
      wires: [
        { from: 'uno:13', to: 'oled:SCL' },
        { from: 'uno:12', to: 'oled:SDA' },
        { from: 'uno:5', to: 'oled:VCC' },
        { from: 'uno:gnd_3', to: 'oled:GND' },
        { from: 'pico:GP0', to: 'dht:DATA' },
        { from: 'pico:3V3', to: 'dht:VCC' },
        { from: 'pico:GND', to: 'dht:GND' },
        { from: 'pi:2', to: 'lcd:SDA' },
        { from: 'pi:3', to: 'lcd:SCL' },
        { from: 'pi:GND.2', to: 'lcd:GND' },
        { from: 'esp:23', to: 'ring:DIN' },
        { from: 'esp:GND.2', to: 'ring:GND' },
        { from: 'esp:VIN', to: 'ring:VCC' },
        { from: 'uno:11', to: 'max:DIN' },
        { from: 'uno:10', to: 'max:CS' },
        { from: 'uno:9', to: 'max:CLK' },
        { from: 'uno:gnd_3', to: 'max:GND' },
        { from: 'max:VCC_OUT', to: 'led:A' },
        { from: 'led:K', to: 'r:p1' },
        { from: 'r:p2', to: 'btn:1l' },
        { from: 'btn:1r', to: 'pico:GP1' },
        { from: 'uno:gnd_3', to: 'pico:GND' },
        { from: 'pico:GND', to: 'pi:GND.2' },
        { from: 'pi:GND.2', to: 'esp:GND.2' },
        { from: 'uno:5', to: 'pico:3V3' },
        { from: 'pico:3V3', to: 'pi:3V3' },
      ],
    },
    {
      name: 'two boards + shared 5V/GND rails',
      components: [
        { id: 'uno2', type: 'openhw-arduino-uno', x: 180, y: 220 },
        { id: 'pico2', type: 'openhw-pico', x: 620, y: 220 },
        { id: 'oled2', type: 'openhw-ssd1306-oled', x: 240, y: 500 },
        { id: 'lcd2', type: 'openhw-lcd1602-i2c', x: 430, y: 500 },
        { id: 'dht2', type: 'openhw-dht22', x: 620, y: 500 },
        { id: 'rgb2', type: 'openhw-rgb-led', x: 810, y: 500 },
        { id: 'btn2', type: 'openhw-pushbutton', x: 1000, y: 500 },
        { id: 'led2', type: 'openhw-led', x: 1170, y: 500 },
      ],
      wires: [
        { from: 'uno2:5', to: 'pico2:3V3' },
        { from: 'pico2:3V3', to: 'oled2:VCC' },
        { from: 'oled2:VCC', to: 'lcd2:VCC' },
        { from: 'lcd2:VCC', to: 'dht2:VCC' },
        { from: 'dht2:VCC', to: 'rgb2:COM' },
        { from: 'uno2:gnd_3', to: 'pico2:GND' },
        { from: 'pico2:GND', to: 'oled2:GND' },
        { from: 'oled2:GND', to: 'lcd2:GND' },
        { from: 'lcd2:GND', to: 'dht2:GND' },
        { from: 'dht2:GND', to: 'rgb2:COM' },
        { from: 'uno2:13', to: 'rgb2:R' },
        { from: 'pico2:GP0', to: 'dht2:DATA' },
        { from: 'pico2:GP1', to: 'btn2:1l' },
        { from: 'btn2:1r', to: 'led2:A' },
        { from: 'led2:K', to: 'rgb2:COM' },
      ],
    },
  ];

  const PROOF = () => {
    const root = document.querySelector('[data-testid="schematic-svg"] svg');
    const num = (v) => Number(v);
    const segments = [...root.querySelectorAll('line.wire-segment')].map((l) => ({
      net: l.getAttribute('data-net'),
      x1: num(l.getAttribute('x1')), y1: num(l.getAttribute('y1')),
      x2: num(l.getAttribute('x2')), y2: num(l.getAttribute('y2')),
    }));
    const bodies = [...root.querySelectorAll('rect.body-bounds')].map((r) => ({
      id: r.getAttribute('data-body-bounds'), x: num(r.getAttribute('x')), y: num(r.getAttribute('y')),
      w: num(r.getAttribute('width')), h: num(r.getAttribute('height')),
    }));
    const near = (a, b) => Math.abs(a - b) < 0.02;
    const crossings = [];
    segments.forEach((s) => bodies.forEach((b) => {
      const inside = near(s.y1, s.y2)
        ? s.y > b.y + 0.01 && s.y < b.y + b.h - 0.01 && Math.max(s.x1, s.x2) > b.x + 0.01 && Math.min(s.x1, s.x2) < b.x + b.w - 0.01
        : s.x > b.x + 0.01 && s.x < b.x + b.w - 0.01 && Math.max(s.y1, s.y2) > b.y + 0.01 && Math.min(s.y1, s.y2) < b.y + b.h - 0.01;
      if (inside) crossings.push(`${s.net} x ${b.id}`);
    }));
    const overlaps = [];
    for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i], b = segments[j];
      const h = near(a.y1, a.y2) && near(b.y1, b.y2) && near(a.y1, b.y1);
      const v = near(a.x1, a.x2) && near(b.x1, b.x2) && near(a.x1, b.x1);
      if (!h && !v) continue;
      const lo = h ? Math.max(Math.min(a.x1, a.x2), Math.min(b.x1, b.x2)) : Math.max(Math.min(a.y1, a.y2), Math.min(b.y1, b.y2));
      const hi = h ? Math.min(Math.max(a.x1, a.x2), Math.max(b.x1, b.x2)) : Math.min(Math.max(a.y1, a.y2), Math.max(b.y1, b.y2));
      if (hi - lo > 0.02) overlaps.push(`${a.net}/${b.net}:${Math.round((hi - lo) * 100) / 100}`);
    }
    // Expected junctions: split collinear segments at every touching endpoint
    // and count nodes incident to three or more directions, per net.
    const netGroupsForJunctions = [...root.querySelectorAll('g.net')];
    const multiPinNets = new Set(netGroupsForJunctions
      .filter((g) => (g.getAttribute('data-nodes') || '').split('|').length > 2)
      .map((g) => g.getAttribute('data-net')));
    const nodes = new Map();
    const addEdge = (net, a, b) => {
      const k = `${net}@${a.x},${a.y}`, l = `${net}@${b.x},${b.y}`;
      if (!nodes.has(k)) nodes.set(k, new Set());
      if (!nodes.has(l)) nodes.set(l, new Set());
      nodes.get(k).add(`${b.x},${b.y}`);
      nodes.get(l).add(`${a.x},${a.y}`);
    };
    segments.forEach((s, i) => {
      const pts = [
        { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 },
      ];
      segments.forEach((t, j) => {
        if (i === j || t.net !== s.net) return;
        [t, { x1: t.x2, y1: t.y2, x2: t.x1, y2: t.y1 }].forEach((u) => {
          if (near(s.y1, s.y2) && near(u.y1, s.y1) && u.x1 > Math.min(s.x1, s.x2) + 0.02 && u.x1 < Math.max(s.x1, s.x2) - 0.02) pts.push({ x: u.x1, y: u.y1 });
          if (near(s.x1, s.x2) && near(u.x1, s.x1) && u.y1 > Math.min(s.y1, s.y2) + 0.02 && u.y1 < Math.max(s.y1, s.y2) - 0.02) pts.push({ x: u.x1, y: u.y1 });
        });
        // Interior crossings (neither endpoint lies on the other segment).
        if (near(s.y1, s.y2) === near(t.y1, t.y2)) return;
        const h = near(s.y1, s.y2) ? s : t, v = near(s.y1, s.y2) ? t : s;
        const x = v.x1, y = h.y1;
        if (x > Math.min(h.x1, h.x2) + 0.02 && x < Math.max(h.x1, h.x2) - 0.02 &&
            y > Math.min(v.y1, v.y2) + 0.02 && y < Math.max(v.y1, v.y2) - 0.02) pts.push({ x, y });
      });
      pts.sort((p, q) => near(s.y1, s.y2) ? p.x - q.x : p.y - q.y);
      for (let k = 1; k < pts.length; k++) addEdge(s.net, pts[k - 1], pts[k]);
    });
    const expectedJunctions = [...nodes.entries()]
      .filter(([k, adj]) => adj.size >= 3 && multiPinNets.has(k.split('@')[0]))
      .map(([k]) => k)
      .sort();
    const actualJunctions = [...root.querySelectorAll('circle.junction[data-junction="true"]')]
      .map((c) => `${c.getAttribute('data-net')}@${num(c.getAttribute('cx'))},${num(c.getAttribute('cy'))}`)
      .sort();
    const labels = [...root.querySelectorAll('g.net-label-group')].map((g) => {
      const t = g.querySelector('text.net-label');
      const r = g.querySelector('rect');
      return {
        net: g.getAttribute('data-net-label-group'), text: t?.textContent,
        size: num(t?.getAttribute('font-size')),
        box: { x: num(r?.getAttribute('x')), y: num(r?.getAttribute('y')), w: num(r?.getAttribute('width')), h: num(r?.getAttribute('height')) },
      };
    });
    const overlapBox = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    const labelCollisions = [];
    labels.forEach((l, i) => {
      bodies.forEach((b) => { if (overlapBox(l.box, b)) labelCollisions.push(`${l.net} over ${b.id}`); });
      labels.slice(i + 1).forEach((o) => { if (overlapBox(l.box, o.box)) labelCollisions.push(`${l.net}/${o.net}`); });
      if (l.box.x < 29 || l.box.y < 29 || l.box.x + l.box.w > 1093 || l.box.y + l.box.h > 700) labelCollisions.push(`${l.net} outside frame`);
    });
    // Last-resort crossings between different nets must be marked with a hop
    // (no junction dot), never confused with a real connection.
    let pointCrossings = 0;
    for (let i = 0; i < segments.length; i++) for (let j = i + 1; j < segments.length; j++) {
      const a = segments[i], b = segments[j];
      if (a.net === b.net || near(a.x1, a.x2) === near(b.x1, b.x2)) continue;
      const h = near(a.y1, a.y2) ? a : b, v = near(a.y1, a.y2) ? b : a;
      const x = v.x1, y = h.y1;
      if (x > Math.min(h.x1, h.x2) + 0.02 && x < Math.max(h.x1, h.x2) - 0.02 &&
          y > Math.min(v.y1, v.y2) + 0.02 && y < Math.max(v.y1, v.y2) - 0.02) pointCrossings++;
    }
    const hops = [...root.querySelectorAll('g.wire-hop[data-wire-hop="true"]')]
      .map((g) => `${num(g.querySelector('circle').getAttribute('cx'))},${num(g.querySelector('circle').getAttribute('cy'))}`)
      .sort();
    const netGroups = [...root.querySelectorAll('g.net')];
    const wires = root.querySelector('g#wires');
    return {
      segments: segments.length, bodies: bodies.length, nets: netGroups.length,
      orthogonal: segments.every((s) => near(s.x1, s.x2) || near(s.y1, s.y2)),
      crossings, overlaps, expectedJunctions, actualJunctions,
      pointCrossings, hops,
      reportedPointCrossings: num(wires?.getAttribute('data-point-crossings')),
      labels: labels.length, readableLabels: labels.every((l) => l.size >= 8 && l.net === l.text),
      labelCollisions,
      unrouted: num(wires?.getAttribute('data-unrouted')),
      reportedOverlaps: num(wires?.getAttribute('data-overlaps')),
      reportedCrossings: num(wires?.getAttribute('data-crossings')),
      grid: wires?.getAttribute('data-grid'),
      multiPinNets: netGroups.filter((g) => (g.getAttribute('data-nodes') || '').split('|').length > 2).length,
    };
  };

  test('dense multi-board circuits: zero crossings, zero overlaps, correct junctions', async ({ page }) => {
    test.setTimeout(240000);
    await page.addInitScript(() => {
      localStorage.setItem('openhw_tour_completed', 'true');
      localStorage.setItem('openhw-tour-completed', 'true');
    });
    for (const circuit of DENSE_CIRCUITS) {
      await page.goto('http://127.0.0.1:5201/simulator', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('main', { timeout: 60000 });
      const setup = await page.evaluate(({ components, wires }) =>
        window.OpenHWE2E.setupCircuit({ components, wires, code: '' }),
      { components: circuit.components, wires: circuit.wires });
      expect(setup.ok).toBe(true);
      await page.waitForTimeout(500);
      await page.getByRole('button', { name: 'Tool', exact: true }).click();
      await page.getByText('Schematic View', { exact: true }).first().click();
      const svg = page.locator('[data-testid="schematic-svg"] svg');
      await svg.waitFor({ state: 'visible', timeout: 30000 });
      await page.waitForFunction(() =>
        document.querySelectorAll('[data-testid="schematic-svg"] svg line.wire-segment').length > 0,
      { timeout: 30000 });
      await page.waitForTimeout(200);

      for (const size of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(size);
        const box = await page.locator('[data-testid="schematic-panel"]').boundingBox();
        expect(box).not.toBeNull();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
        expect(box.y + box.height).toBeLessThanOrEqual(size.height + 1);
      }

      const proof = await page.evaluate(PROOF);
      console.log(`[schematic] ${circuit.name}:`, JSON.stringify({
        expectedJunctions: proof.expectedJunctions, actualJunctions: proof.actualJunctions,
        segments: proof.segments, nets: proof.nets, bodies: proof.bodies,
        crossings: proof.crossings.length, overlaps: proof.overlaps.length,
        pointCrossings: proof.pointCrossings, hops: proof.hops.length,
        junctions: proof.actualJunctions.length, grid: proof.grid,
      }));
      expect(proof.segments).toBeGreaterThan(0);
      expect(proof.orthogonal, 'all segments axis-aligned').toBe(true);
      expect(proof.crossings, 'zero wire/body crossings').toEqual([]);
      expect(proof.overlaps, 'zero wire-wire overlaps').toEqual([]);
      expect(proof.unrouted, 'every net fully routed').toBe(0);
      expect(proof.reportedOverlaps).toBe(0);
      expect(proof.reportedCrossings).toBe(0);
      expect(proof.expectedJunctions, 'junction dots match branch points').toEqual(proof.actualJunctions);
      expect(proof.hops.length, 'every crossing is marked with a hop').toBe(proof.pointCrossings);
      expect(proof.reportedPointCrossings).toBe(proof.pointCrossings);
      expect(proof.hops.filter((h) => proof.actualJunctions.some((j) => j.endsWith(`@${h}`)))).toEqual([]);
      expect(proof.multiPinNets).toBeGreaterThan(0);
      expect(proof.labels).toBe(proof.nets);
      expect(proof.readableLabels, 'net labels present and >= 8px').toBe(true);
      expect(proof.labelCollisions, 'labels clear of bodies, frame and each other').toEqual([]);

      const shot = path.join(__dirname, 'test-results', `schematic-proof-${circuit.name.replace(/[^a-z0-9]+/gi, '-')}.png`);
      fs.mkdirSync(path.dirname(shot), { recursive: true });
      await page.locator('[data-testid="schematic-panel"]').screenshot({ path: shot });
      expect(fs.statSync(shot).size).toBeGreaterThan(1000);
      console.log(`[schematic] screenshot: ${shot} (${fs.statSync(shot).size} bytes)`);

      // PDF export stays wired to the same generated SVG.
      const [popup] = await Promise.all([
        page.waitForEvent('popup', { timeout: 30000 }),
        page.locator('[data-testid="schematic-download-pdf"]').click(),
      ]);
      await popup.waitForLoadState('domcontentloaded');
      await expect(popup.locator('svg')).toHaveCount(1);
      await popup.close();
    }
  });
});
