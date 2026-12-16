/**
 * autocoding.js — board-aware, deterministic AutoCode generation.
 *
 * The autowiring WASM engine only reads `autocoding.arduino` from a COMPONENT
 * manifest (see openhw-studio-autowiring/src/lib.rs::generate_code_for_component).
 * That is correct for AVR/Pico/STM32, but the newer board families need a
 * different source language:
 *
 *   ESP32-S3/C3/C6 -> Arduino C++ on esp32sim's proven host bridges
 *   Pi 3 / rp4a / Pi 5 -> CPython (RPi.GPIO, gpiozero, smbus, spidev) on Pyodide
 *   rp4b -> BusyBox shell lines (`/bin/guestbus`, sysfs) typed into the guest
 *
 * Both sides of the contract now live in the component manifests, next to the
 * existing `autocoding.arduino` variants:
 *   - the BOARD manifest carries `autocode.pinRoles` (the proven pin ids —
 *     no new pins are invented; every value is an existing manifest pin id);
 *   - the COMPONENT manifest carries per-family variants under
 *     `autocoding.<esp32s3|esp32c3|esp32c6|pi|rp4b>`.
 *
 * Pin placeholders (`${A}`, `${SDA}`, `${PWM}`, …) are resolved from the
 * traced wire graph first, then from the board's pin roles. Blocks use the
 * same stable `autocoding for <component id> start/end` markers as the WASM
 * path, so re-running AutoCode replaces rather than appends.
 */
import { COMPONENT_REGISTRY } from './componentRegistry';

const PIN_PLACEHOLDER = /\$\{([A-Z][A-Z0-9_]*)\}/g;

/**
 * Consecutive AutoCode clicks can land before React commits the previous
 * projectFiles update to the live ref. Keep the last generated content for
 * each board/main file so the next block merges into the SAME source instead
 * of silently replacing it.
 */
const generatedFileCache = new Map();
const fileCacheStore = () => {
  if (typeof window === 'undefined') return generatedFileCache;
  if (!window.__openhwAutocodeFiles) window.__openhwAutocodeFiles = {};
  return window.__openhwAutocodeFiles;
};
export const getGeneratedFile = (key) => fileCacheStore()[key] ?? generatedFileCache.get(key) ?? null;
export const setGeneratedFile = (key, content) => {
  generatedFileCache.set(key, content);
  fileCacheStore()[key] = content;
};

/** Passive components whose pins are internally connected. */
const PASSIVE_THROUGH = {
  'openhw-resistor': [['p1', 'p2']],
  'wokwi-resistor': [['p1', 'p2']],
  'openhw-led': [['A', 'K']],
  'wokwi-led': [['A', 'K']],
  'openhw-pushbutton': [['1l', '1r'], ['2l', '2r']],
  'wokwi-pushbutton': [['1l', '1r'], ['2l', '2r']],
};

const isMicroPythonEnv = (boardComp) => {
  const raw = boardComp?.attrs?.env ?? boardComp?.attrs?.rp2040Mode ?? '';
  const env = String(raw && typeof raw === 'object' ? (raw.value ?? raw.default ?? '') : raw).toLowerCase();
  return env.includes('micropython') || env === 'py' || env.includes('circuitpython');
};

/** Canonicalise a board pin id to what actually exists in the manifest. */
function canonicalBoardPin(rawPin, pinIds) {
  const pin = String(rawPin || '').trim();
  if (!pin) return null;
  if (pinIds.has(pin)) return pin;
  const upper = pin.toUpperCase();
  if (upper === 'GND' || upper === 'VIN' || upper === '3V3') {
    for (const id of pinIds) if (id.toUpperCase() === upper) return id;
  }
  const numeric = /^(?:GPIO|GP|D|A)(\d+)$/i.exec(pin);
  if (numeric) {
    const bare = numeric[1];
    if (pinIds.has(bare)) return bare;
    const gp = `GP${bare}`;
    if (pinIds.has(gp)) return gp;
    const gpio = `GPIO${bare}`;
    if (pinIds.has(gpio)) return gpio;
  }
  return null;
}

/**
 * BFS from `compId:pinRole` to a pin on `boardId`, following wires in both
 * directions and crossing passive components (LED/resistor/button).
 */
function traceBoardPin(compId, pinRole, boardId, wires, components, pinIds) {
  const typeById = new Map((components || []).map((c) => [String(c?.id), String(c?.type || '')]));
  const adj = new Map();
  for (const w of wires || []) {
    const from = String(w?.from || '');
    const to = String(w?.to || '');
    if (!from || !to) continue;
    if (!adj.has(from)) adj.set(from, []);
    if (!adj.has(to)) adj.set(to, []);
    adj.get(from).push(to);
    adj.get(to).push(from);
  }
  const start = `${compId}:${pinRole}`;
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const node = queue.shift();
    const cut = node.indexOf(':');
    if (cut < 0) continue;
    const nodeComp = node.slice(0, cut);
    const nodePin = node.slice(cut + 1);
    if (String(nodeComp) === String(boardId)) {
      const canonical = canonicalBoardPin(nodePin, pinIds);
      if (canonical) return canonical;
    }
    for (const next of adj.get(node) || []) {
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
    const pairs = PASSIVE_THROUGH[typeById.get(nodeComp)] || [];
    for (const [a, b] of pairs) {
      const other = a === nodePin ? b : (b === nodePin ? a : null);
      if (!other) continue;
      const next = `${nodeComp}:${other}`;
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  return null;
}

function variantOrder(boardMeta, boardComp) {
  const family = String(boardMeta?.family || '');
  if (family.startsWith('esp32') && family !== 'esp32') {
    return [family, 'esp32', 'arduino'];
  }
  if (family === 'pyodide-pi') return ['pi', 'arduino'];
  if (family === 'sbc-emu') return ['rp4b', 'arduino'];
  // A MicroPython env on a board that actually bridges MicroPython (Pico /
  // ESP32-CAM) keeps the existing worker path unless a variant is declared.
  if (isMicroPythonEnv(boardComp)) return ['micropython', 'arduino'];
  return [];
}

/**
 * Build a board-specific snippet. Returns null when the board has no
 * `autocode` metadata or the component has no variant for it — in that case
 * the caller falls back to the WASM autowiring worker unchanged.
 */
export function generateBoardAutocode({
  boardComp, boardKind, compId, wires, components, manifest,
}) {
  if (!boardComp || !manifest) return null;
  const boardManifest = COMPONENT_REGISTRY[String(boardComp.type || '')]?.manifest || {};
  const meta = boardManifest.autocode;
  if (!meta || !meta.language) return null;

  const orders = variantOrder(meta, boardComp);
  const autocoding = manifest.autocoding || {};
  let variant = null;
  let template = null;
  for (const key of orders) {
    if (autocoding[key]) { variant = key; template = autocoding[key]; break; }
  }
  if (!template) return null;

  const pinIds = new Set((boardManifest.pins || []).map((p) => String(p?.id || '')));
  const roles = meta.pinRoles || {};
  const sysfsRoles = new Set(meta.sysfsRoles || []);
  const suffix = String(compId || '').replace(/[^\w-]/g, '_');
  const parts = ['globals', 'setup', 'loop'].map((k) => String(template[k] || ''));
  const raw = parts.join('\n');
  const needed = [...new Set([...raw.matchAll(PIN_PLACEHOLDER)].map((m) => m[1]))]
    .filter((role) => role !== 'COMP_SUFFIX');

  const resolved = {};
  for (const role of needed) {
    const viaWire = traceBoardPin(compId, role, boardComp.id, wires, components, pinIds);
    let pin = viaWire || roles[role] || null;
    if (pin && !pinIds.has(String(pin))) {
      // Never emit a pin the board manifest does not expose.
      const canonical = canonicalBoardPin(pin, pinIds);
      pin = canonical || null;
    }
    if (!pin) return null;
    if (sysfsRoles.has(role) && Number.isFinite(Number(meta.gpioBase))) {
      const n = Number(pin);
      if (!Number.isFinite(n)) return null;
      pin = String(Number(meta.gpioBase) + n);
    }
    resolved[role] = String(pin);
  }

  const fill = (text) => String(text || '')
    .replace(/\$\{COMP_SUFFIX\}/g, suffix)
    .replace(/\$\{COMP_ID\}/g, String(compId || ''))
    .replace(PIN_PLACEHOLDER, (match, role) => (resolved[role] !== undefined ? resolved[role] : match));

  const filled = {
    globals: fill(parts[0]),
    setup: fill(parts[1]),
    loop: fill(parts[2]),
  };
  const language = String(meta.language);
  const snippet = language === 'arduino'
    ? filled
    : { source: [filled.globals, filled.setup, filled.loop].filter((s) => s.trim()).join('\n').trim() + '\n' };
  if (!snippet.source && !filled.globals && !filled.setup && !filled.loop) return null;

  return {
    boardType: String(boardComp.type || ''),
    boardKind: String(boardKind || ''),
    family: String(meta.family || ''),
    language,
    variant,
    pins: resolved,
    snippet,
    libraries: Array.isArray(manifest?.libraries)
      ? [...manifest.libraries]
      : (Array.isArray(autocoding.libraries) ? [...autocoding.libraries] : []),
    // Pico env: still not bridged on esp32sim (see boards-registry limits).
    micropythonEnv: isMicroPythonEnv(boardComp),
  };
}

/**
 * Source a generated Python/shell file starts from. createDefaultMainCode()
 * still writes an ESP32 MicroPython hello-world preamble for rp4a (its family
 * token is 'rp4a', not 'pi*'), which the Pyodide host cannot import. Strip
 * that whole preamble while keeping any real user content.
 */
export function baseAutocodeSource(prior, boardKind, language) {
  if (language === 'arduino') return String(prior || '');
  let text = String(prior || '');
  if (text.includes('ESP32 MicroPython Ready')) {
    const tail = text.indexOf('time.sleep(1)');
    text = tail >= 0 ? text.slice(tail + 'time.sleep(1)'.length) : '';
  }
  const kept = text.split('\n').filter((line) =>
    !/^\s*(?:import time|from machine import Pin|print\("ESP32 MicroPython Ready"\)|led = Pin\(2, Pin\.OUT\))/.test(line),
  ).join('\n');
  return kept.trim() ? kept : (language === 'shell'
    ? '# rp4b guest shell commands (typed into the guest UART)\n'
    : `# ${boardKind} generated script\n`);
}

/**
 * Marker-aware merge for Arduino C++. projectUtils.mergeCodeSnippet() uses a
 * `\s*` tail that swallows the indentation of the following line when a block
 * is removed, so re-running AutoCode changes nearby whitespace and breaks
 * byte-for-byte determinism. This version removes only the marker lines and
 * the lines between them.
 */
function mergeArduinoAutocode(code, snippet, compId) {
  const start = `// autocoding for ${compId} start`;
  const end = `// autocoding for ${compId} end`;
  let lines = String(code || '').split('\n');
  const kept = [];
  let skipping = false;
  let dropBlank = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (dropBlank && trimmed === '') { dropBlank = false; continue; }
    dropBlank = false;
    if (!skipping && trimmed === start) { skipping = true; continue; }
    if (skipping) {
      if (trimmed === end) { skipping = false; dropBlank = true; }
      continue;
    }
    kept.push(line);
  }
  lines = kept;
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();

  const globals = String(snippet.globals || '').replace(/\n+$/, '');
  const setup = String(snippet.setup || '').replace(/\n+$/, '');
  const loop = String(snippet.loop || '').replace(/\n+$/, '');

  const globalsBlock = globals
    ? [start, ...globals.split('\n'), end, '']
    : [];
  const fnBlock = (body) => body
    ? [`  ${start}`, ...body.split('\n').map((l) => `  ${l}`), `  ${end}`]
    : [];

  if (!lines.some((l) => /\bvoid\s+setup\s*\(/.test(l))) {
    lines = [...lines, '', 'void setup() {', '}', '', 'void loop() {', '}', ''];
  }
  const globalsAt = lines.findIndex((l) => /\bvoid\s+(setup|loop)\s*\(/.test(l));
  if (globalsBlock.length) lines.splice(globalsAt < 0 ? lines.length : globalsAt, 0, ...globalsBlock);

  const inject = (signature, body) => {
    if (!body) return;
    const idx = lines.findIndex((l) => l.includes(signature));
    const block = fnBlock(body);
    if (idx >= 0) lines.splice(idx + 1, 0, ...block);
    else lines.push('', signature, ...block, '}');
  };
  inject('void setup() {', setup);
  inject('void loop() {', loop);
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return `${lines.join('\n')}\n`;
}

/** Remove a previously generated block, then insert the new one. */
export function mergeBoardAutocode(currentCode, generated, compId) {
  const code = String(currentCode || '');
  if (generated.language === 'arduino') {
    return mergeArduinoAutocode(code, generated.snippet, compId);
  }
  const marker = `autocoding for ${compId}`;
  const lines = code.split('\n');
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    if (/^\s*(?:\/\/|#)\s*.*autocoding for .* start\s*$/.test(line) && line.includes(marker)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      if (/^\s*(?:\/\/|#)\s*.*autocoding for .* end\s*$/.test(line) && line.includes(marker)) skipping = false;
      continue;
    }
    kept.push(line);
  }
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();
  const start = `# autocoding for ${compId} start`;
  const end = `# autocoding for ${compId} end`;
  const source = String(generated.snippet.source || '').replace(/\n+$/, '');
  return [...kept, start, source, end, ''].join('\n');
}

/** Read-only e2e probe: what AutoCode generated for each component. */
export function recordAutocode(entry) {
  if (typeof window === 'undefined') return;
  if (!Array.isArray(window.__openhwAutocodeLog)) window.__openhwAutocodeLog = [];
  const last = window.__openhwAutocodeLog[window.__openhwAutocodeLog.length - 1];
  if (last && last.compId === entry.compId && last.boardId === entry.boardId && last.content === entry.content) return;
  window.__openhwAutocodeLog.push({ ...entry, at: Date.now() });
  if (window.__openhwAutocodeLog.length > 50) window.__openhwAutocodeLog.shift();
}
