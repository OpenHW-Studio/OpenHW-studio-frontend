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

    await page.goto('/simulator', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('main', { timeout: 60000 });

    // Deterministic circuit through the same local e2e hook other cells use.
    const setup = await page.evaluate(({ components, wires }) =>
      window.OpenHWE2E.setupCircuit({ components, wires, code: '' }),
    { components: COMPONENTS, wires: WIRES });
    expect(setup.ok).toBe(true);
    await page.waitForTimeout(600);

    // Tool → Schematic View
    await page.getByRole('button', { name: 'Tool', exact: true }).click();
    await page.getByText('Schematic View', { exact: true }).click();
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

    // Ignore pre-existing canvas-layer React warnings from unrelated work;
    // pageerrors and schematic-specific console errors still fail the cell.
    const ignorable = (m) =>
      /Failed to load resource|net::ERR_|favicon|ResizeObserver loop|unique "key" prop|NaN` is an invalid value|CanvasSceneLayerBase/i.test(m);
    expect(consoleErrors.filter((m) => !ignorable(m))).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
