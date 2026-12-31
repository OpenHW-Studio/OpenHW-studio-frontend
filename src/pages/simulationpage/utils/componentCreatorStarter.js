// In-Simulator Component Creator — pure starter-file + parsing helpers.
// No React, no store: placement (useComponentPlacement), the designer panel
// (ComponentCreatorPanel) and the palette starter registration
// (emulatorLoader) all converge on the constants/helpers here.

export const CREATE_COMPONENT_TYPE = 'openhw-create-component';
export const CREATE_COMPONENT_LABEL = 'Create Component';
export const CREATE_WASM_COMPONENT_TYPE = 'openhw-create-wasm-component';
export const CREATE_WASM_COMPONENT_LABEL = 'Create WASM Component';

// The two palette "create" action tiles are not components: they never get
// Edit-duplicate/Delete context-menu items and never register as types.
export function isCreateStarterType(type) {
  return type === CREATE_COMPONENT_TYPE || type === CREATE_WASM_COMPONENT_TYPE;
}
export const STARTER_W = 140;
export const STARTER_H = 96;
export const COMPONENTS_ROOT = 'project/components';
export const GRID = 24;

export function toPascalCase(s) {
  const out = String(s || '')
    .replace(/[^a-zA-Z0-9]+(.)/g, (_, c) => c.toUpperCase())
    .replace(/^[a-z]/, (c) => c.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, '');
  return out || 'MyComponent';
}

// project/components/<folder>/... → <folder>, else null.
export function parseComponentFolderPath(filePath) {
  const m = String(filePath || '').match(/^project\/components\/([^/]+)\//);
  return m ? m[1] : null;
}

// my-component, my-component-2, ... first name not present in existing paths.
// baseName defaults to 'my-component' (normal starter); the WASM starter
// passes 'wasm-component'.
export function nextComponentFolder(existingPaths, baseName = 'my-component') {
  const base = String(baseName || 'my-component').trim() || 'my-component';
  const taken = new Set();
  for (const p of existingPaths || []) {
    const folder = parseComponentFolderPath(p?.path || p?.id || p);
    if (folder) taken.add(folder);
  }
  let candidate = base;
  let i = 2;
  while (taken.has(candidate)) {
    candidate = `${base}-${i}`;
    i += 1;
  }
  return candidate;
}

// Folder-safe slug for a component type ('OpenHW LED!' → 'openhw-led').
export function sanitizeFolderBase(value) {
  const out = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  return out || 'component';
}

function escapeTemplateLiteral(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${');
}

function unescapeTemplateLiteral(value) {
  return String(value || '')
    .replace(/\\\$\{/g, '${')
    .replace(/\\`/g, '`')
    .replace(/\\\\/g, '\\');
}

export function clampBoundsToCanvas(bounds, compW, compH) {
  const cw = Math.max(GRID, Number(compW) || GRID);
  const ch = Math.max(GRID, Number(compH) || GRID);
  const safe = bounds || { x: 0, y: 0, w: cw, h: ch };
  const bw = Math.max(1, Math.min(Number(safe.w) || GRID, cw));
  const bh = Math.max(1, Math.min(Number(safe.h) || GRID, ch));
  const bx = Math.max(0, Math.min(Number(safe.x) || 0, cw - bw));
  const by = Math.max(0, Math.min(Number(safe.y) || 0, ch - bh));
  return { x: Math.round(bx), y: Math.round(by), w: Math.round(bw), h: Math.round(bh) };
}

export function parseBoundsFromUiSource(source, fallback) {
  const m = String(source || '').match(
    /BOUNDS\s*=\s*\{\s*x:\s*([\d.-]+)\s*,\s*y:\s*([\d.-]+)\s*,\s*w:\s*([\d.-]+)\s*,\s*h:\s*([\d.-]+)/,
  );
  if (!m) return fallback || { x: 0, y: 0, w: STARTER_W, h: STARTER_H };
  return {
    x: Number(m[1]) || 0,
    y: Number(m[2]) || 0,
    w: Number(m[3]) || 0,
    h: Number(m[4]) || 0,
  };
}

export function writeBoundsToUiSource(source, bounds) {
  const line = `export const BOUNDS = { x: ${Math.round(bounds.x) || 0}, y: ${Math.round(bounds.y) || 0}, w: ${Math.round(bounds.w) || 0}, h: ${Math.round(bounds.h) || 0} };`;
  const text = String(source || '');
  const re = /export\s+const\s+BOUNDS\s*=\s*\{[^}]*\};?/;
  if (re.test(text)) return text.replace(re, line);
  const importMatch = text.match(/^import[^\n]*\n/);
  if (importMatch) {
    const at = importMatch.index + importMatch[0].length;
    return `${text.slice(0, at)}\n${line}\n${text.slice(at)}`;
  }
  return `${line}\n${text}`;
}

// Extract the source SVG from an old-editor SVG-mode ui.tsx
// (String.raw markers __openhwSvgSource / __openhwSvgMarkup).
const SVG_SOURCE_VAR = '__openhwSvgSource';
const SVG_MARKUP_VAR = '__openhwSvgMarkup';

export function extractSvgFromUiSource(source) {
  const normalized = String(source || '').replace(/\r\n/g, '\n');
  const sourceMatch = normalized.match(
    new RegExp('const\\s+' + SVG_SOURCE_VAR + '\\s*=\\s*String\\.raw`([\\s\\S]*?)`'),
  );
  if (sourceMatch?.[1]) return unescapeTemplateLiteral(sourceMatch[1]);
  const markupMatch = normalized.match(
    new RegExp('const\\s+' + SVG_MARKUP_VAR + '\\s*=\\s*String\\.raw`([\\s\\S]*?)`'),
  );
  if (markupMatch?.[1]) {
    const decoded = unescapeTemplateLiteral(markupMatch[1]);
    const nested = decoded.match(/<svg[\s\S]*?<\/svg>/i);
    if (nested) return nested[0];
  }
  return '';
}

// Same fluid-SVG transform the old Component Editor uses for previews.
export function svgToFluid(svg) {
  if (!svg) return svg;
  const vbMatch = svg.match(/\bviewBox="([^"]+)"/);
  let viewBox = vbMatch ? vbMatch[1] : null;
  if (!viewBox) {
    const wm = svg.match(/<svg\b[^>]*?\bwidth="([\d.]+)"/);
    const hm = svg.match(/<svg\b[^>]*?\bheight="([\d.]+)"/);
    const vw = wm ? parseFloat(wm[1]) : 100;
    const vh = hm ? parseFloat(hm[1]) : 80;
    viewBox = `0 0 ${vw} ${vh}`;
  }
  return svg.replace(/<svg(\b[^>]*?)>/, (_, attrs) => {
    const cleaned = attrs
      .replace(/\s+viewBox="[^"]*"/gi, '')
      .replace(/\s+width="[^"]*"/gi, '')
      .replace(/\s+height="[^"]*"/gi, '');
    return `<svg${cleaned} viewBox="${viewBox}" width="100%" height="100%">`;
  });
}

export function starterManifest(folderType) {
  return {
    type: folderType,
    apiVersion: 1,
    capabilities: ['gpio'],
    label: 'My Component',
    description: 'A custom component created in the Simulator. Edit manifest.json to rename it.',
    group: 'Custom',
    w: STARTER_W,
    h: STARTER_H,
    pins: [
      { id: 'IN', x: 0, y: 48, type: 'digital', direction: 'input', description: 'Input' },
      { id: 'OUT', x: STARTER_W, y: 48, type: 'digital', direction: 'output', description: 'Output' },
    ],
  };
}

export function starterUiCode(folderType) {
  const name = toPascalCase(folderType);
  const bounds = { x: 6, y: 6, w: STARTER_W - 12, h: STARTER_H - 12 };
  const sourceSvg = `<svg width="${STARTER_W}" height="${STARTER_H}" viewBox="0 0 ${STARTER_W} ${STARTER_H}" xmlns="http://www.w3.org/2000/svg">
  <rect x="2" y="2" width="${STARTER_W - 4}" height="${STARTER_H - 4}" rx="6" fill="#1e1e2e" stroke="#4ade80" stroke-width="2"/>
  <text x="${STARTER_W / 2}" y="${STARTER_H / 2 - 2}" text-anchor="middle" fill="#4ade80" font-size="12" font-family="monospace">My Component</text>
  <text x="${STARTER_W / 2}" y="${STARTER_H / 2 + 14}" text-anchor="middle" fill="#94a3b8" font-size="8" font-family="monospace">IN → OUT</text>
</svg>`;
  const fluidSvg = svgToFluid(sourceSvg);
  return `import React from 'react';

export const BOUNDS = { x: ${bounds.x}, y: ${bounds.y}, w: ${bounds.w}, h: ${bounds.h} };

// ── Component UI (SVG mode) ───────────────────────────────────────
const ${SVG_SOURCE_VAR} = String.raw\`${escapeTemplateLiteral(sourceSvg)}\`;
const ${SVG_MARKUP_VAR} = String.raw\`${escapeTemplateLiteral(fluidSvg)}\`;

export const ${name}UI = ({ state, attrs, isRunning }: { state:any; attrs:any; isRunning:boolean }) => (
    <div style={{ pointerEvents:'none', position:'absolute', inset:0 }} dangerouslySetInnerHTML={{ __html: ${SVG_MARKUP_VAR} }} />
);
`;
}

// ── Manifest-adapted stubs (palette Edit→Duplicate of builtins without
// harvested raw sources) ────────────────────────────────────────────────────
// A stub UI/logic pair generated from the source manifest: pin ids are the
// builtin's own (so wiring names match), logic passes the first input-ish
// pin through to the first output-ish pin. These are NOT copies of builtin
// logic/UI — callers must not claim otherwise.
export function manifestStubUiCode(folderType, manifest) {
  const name = toPascalCase(folderType);
  const w = Math.max(24, Number(manifest?.w) || STARTER_W);
  const h = Math.max(24, Number(manifest?.h) || STARTER_H);
  const label = String(manifest?.label || 'Component').replace(/[<>&"]/g, '');
  const pinIds = (manifest?.pins || []).map((p) => String(p?.id || '')).filter(Boolean);
  return `import React from 'react';

export const BOUNDS = { x: 6, y: 6, w: ${Math.max(10, Math.round(w) - 12)}, h: ${Math.max(10, Math.round(h) - 12)} };

// Stub UI generated from the source component's manifest (palette
// Edit→Duplicate). Replace with your own drawing in ui.tsx.
export const ${name}UI = ({ state, attrs, isRunning }: { state:any; attrs:any; isRunning:boolean }) => (
    <div style={{ pointerEvents: 'none', position: 'absolute', inset: 0, boxSizing: 'border-box', border: '2px solid #38bdf8', borderRadius: 6, background: '#1e293b', color: '#e2e8f0', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, padding: 4, fontFamily: 'monospace' }}>
        <div style={{ fontSize: 11, fontWeight: 700 }}>{${JSON.stringify(label)}}</div>
        <div style={{ fontSize: 9, color: '#94a3b8' }}>{${JSON.stringify(pinIds.join(' · ') || 'no pins')}}</div>
    </div>
);
`;
}

export function manifestStubLogicCode(folderType, manifest) {
  const name = toPascalCase(folderType);
  const pins = (manifest?.pins || []).filter((p) => p?.id);
  const inPin = pins.find((p) => ['input', 'inout'].includes(String(p.direction || '').toLowerCase())) || pins[0] || null;
  const outPin =
    pins.find((p) => String(p.direction || '').toLowerCase() === 'output') ||
    pins.find((p) => String(p.direction || '').toLowerCase() === 'inout' && p !== inPin) ||
    (pins.length > 1 && pins[pins.length - 1] !== inPin ? pins[pins.length - 1] : null);
  const body =
    inPin && outPin
      ? `        const v = this.getPinVoltage('${inPin.id}') || 0;\n        this.state = { input: v };\n        this.setPinVoltage('${outPin.id}', v);`
      : `        this.state = {};`;
  return `import { BaseComponent } from '../BaseComponent';

// Stub logic generated from the source component's manifest (palette
// Edit→Duplicate): passes the first input pin through to the first output
// pin. Replace with the real behaviour in logic.ts.
export class ${name}Logic extends BaseComponent {
    private state: any = {};

    reset() { this.state = {}; }

    getSyncState() { return this.state; }

    update(cpuCycles: number, wires: any[], allInstances: any[]) {
${body}
    }

    onPinStateChange(pinId: string, isHigh: boolean, cpuCycles: number) {}
}
`;
}

export function starterLogicCode(folderType) {
  const name = toPascalCase(folderType);
  return `import { BaseComponent } from '../BaseComponent';

export class ${name}Logic extends BaseComponent {
    private state: any = { outputHigh: false };

    reset() {
        super.reset();
        this.state = { outputHigh: false };
    }

    getSyncState() { return this.state; }

    uiState() { return { f: {}, i: { outputHigh: this.state?.outputHigh ? 1 : 0 } }; }

    update(timeOrCtx: any, wires?: any[], allInstances?: any[]) {
        const inputHigh = this.getPin('IN') >= 2.5;
        this.state = { outputHigh: inputHigh };
        this.setPin('OUT', inputHigh ? 5 : 0);
    }

    onPinStateChange(pinId: string, isHigh: boolean, cpuCycles: number) {}
}
`;
}

// ── WASM starter (the "Create WASM Component" palette tile) ───────────────
// A minimal hand-built WebAssembly module exports and2(i32,i32)->i32; the
// logic class instantiates it asynchronously and uses it when available,
// with a pure-JS fallback computed inline until/if instantiation succeeds.
// This is the former 'wasm-and' designer template, kept as the WASM tile's
// starter (the templates gallery UI itself was removed).
const WASM_AND2_B64 = 'AGFzbQEAAAABBwFgAn9/AX8DAgEABwgBBGFuZDIAAAoJAQcAIAAgAXEL';

function wasmLogicCode(folderType) {
  const name = toPascalCase(folderType);
  return `import { BaseComponent } from '../BaseComponent';

const WASM_B64 = '${WASM_AND2_B64}';
let wasmExports: any = null;
try {
    const bytes = Uint8Array.from(atob(WASM_B64), (c: string) => c.charCodeAt(0));
    WebAssembly.instantiate(bytes).then((r: any) => { wasmExports = r.instance.exports; }).catch(() => { wasmExports = null; });
} catch (e) { wasmExports = null; }

export class ${name}Logic extends BaseComponent {
    private state: any = { a: false, b: false, y: false };

    reset() {
        super.reset();
        this.state = { a: false, b: false, y: false };
    }

    getSyncState() { return this.state; }

    uiState() { return { f: {}, i: { a: this.state?.a ? 1 : 0, b: this.state?.b ? 1 : 0, y: this.state?.y ? 1 : 0 } }; }

    update(timeOrCtx: any, wires?: any[], allInstances?: any[]) {
        const a = (this.getPin('A') || 0) >= 2.5;
        const b = (this.getPin('B') || 0) >= 2.5;
        const out = wasmExports?.and2 ? !!wasmExports.and2(a ? 1 : 0, b ? 1 : 0) : (a && b);
        this.state = { a, b, y: out };
        this.setPin('Y', out ? 5 : 0);
    }

    onPinStateChange(pinId: string, isHigh: boolean, cpuCycles: number) {}
}
`;
}

function wasmUiCode(folderType) {
  const name = toPascalCase(folderType);
  return `import React from 'react';

export const BOUNDS = { x: 6, y: 6, w: 132, h: 84 };

export const ${name}UI = ({ state, attrs, isRunning }: { state:any; attrs:any; isRunning:boolean }) => {
    const dot = (on: any) => ({ width: 10, height: 10, borderRadius: '50%', background: on ? '#4ade80' : '#374151', border: '1px solid #0f172a' });
    return (
        <div style={{ pointerEvents: 'none', position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={dot(state?.a)} />
                <div style={dot(state?.b)} />
            </div>
            <div style={{ width: 44, height: 52, borderRadius: '0 22px 22px 0', background: '#1e293b', border: '2px solid #38bdf8', color: '#e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, fontWeight: 800, fontFamily: 'monospace' }}>&amp;</div>
            <div style={dot(state?.y)} />
            <div style={{ color: '#7dd3fc', fontSize: 9, fontFamily: 'monospace', fontWeight: 700 }}>WASM</div>
        </div>
    );
};
`;
}

export function wasmStarterManifest(folderType) {
  return {
    type: folderType,
    apiVersion: 1,
    capabilities: ['gpio'],
    label: 'WASM AND Gate',
    description: 'AND gate whose logic runs in WebAssembly (embedded and2 module, JS fallback).',
    group: 'Custom',
    logicKind: 'wasm',
    w: 144,
    h: 96,
    pins: [
      { id: 'A', x: 0, y: 24, type: 'digital', direction: 'input', description: 'Input A' },
      { id: 'B', x: 0, y: 72, type: 'digital', direction: 'input', description: 'Input B' },
      { id: 'Y', x: 144, y: 48, type: 'digital', direction: 'output', description: 'Output Y' },
    ],
  };
}

export function starterValidationCode() {
  return `// Return { pass: true } for OK, { pass: false, message: '...' } for an error.
// Example rule:
// export const validation = [
//   {
//     id: 'my-component-vcc',
//     description: 'VCC must be connected',
//     check: (component, wires) => ({ pass: true }),
//   },
// ];
export const validation = [];
`;
}

export function starterIndexCode(folderType) {
  const name = toPascalCase(folderType);
  return `import manifest from './manifest.json';
import { ${name}UI, BOUNDS } from './ui';
import { ${name}Logic } from './logic';
import { validation } from './validation';

export default {
    manifest,
    UI: ${name}UI,
    LogicClass: ${name}Logic,
    BOUNDS,
    validation,
};
`;
}

// Mirrors real emulator components (e.g. logic-and-gate/schematic.ts).
// The schematic exporter falls back to a manifest-derived symbol for custom
// components, so this file is a starting point for hand-drawn symbols.
export function starterSchematicCode() {
  return `// Schematic symbol for Schematic View export. Custom components without a
// schematic.ts get a manifest-derived rectangle + labelled pins instead.
import type { SchematicSymbol } from "../schematic-types";
import { makeBaseSymbol } from "../schematic-helpers";
import manifest from "./manifest.json";

const symbol: SchematicSymbol = makeBaseSymbol(manifest);
export default symbol;
`;
}

export function starterDocCode(folderType, manifest) {
  const label = manifest?.label || 'My Component';
  const pins = manifest?.pins || [];
  const rows = pins
    .map(
      (p) =>
        `        <tr><td><code>${p.id}</code></td><td>${p.type || 'digital'}${p.direction ? ' / ' + p.direction : ''}</td><td>${p.description || ''}</td><td>${p.x}, ${p.y}</td></tr>`,
    )
    .join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>${label} | OpenHW Studio</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; color: #1f2937; }
  table { border-collapse: collapse; margin: 12px 0; }
  th, td { border: 1px solid #d1d5db; padding: 6px 12px; text-align: left; }
  code { background: #f3f4f6; padding: 1px 5px; border-radius: 4px; }
</style>
</head>
<body>
<h1>${label}</h1>
<p>${manifest?.description || 'Custom component documentation.'}</p>
<p>Type: <code>${folderType}</code> · Size: ${manifest?.w || STARTER_W} × ${manifest?.h || STARTER_H}</p>
<h2>Pins</h2>
<table>
  <tr><th>Pin</th><th>Type</th><th>Description</th><th>X, Y</th></tr>
${rows}
</table>
<p>Edit this page in <code>doc/index.html</code> — it is shown in the designer Docs tab.</p>
</body>
</html>
`;
}

// [{ relativePath, content }] for a fresh component folder.
export function buildStarterFiles(folderType) {
  const manifest = starterManifest(folderType);
  return [
    { relativePath: 'manifest.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
    { relativePath: 'ui.tsx', content: starterUiCode(folderType) },
    { relativePath: 'logic.ts', content: starterLogicCode(folderType) },
    { relativePath: 'validation.ts', content: starterValidationCode() },
    { relativePath: 'index.ts', content: starterIndexCode(folderType) },
    { relativePath: 'schematic.ts', content: starterSchematicCode() },
    { relativePath: 'doc/index.html', content: starterDocCode(folderType, manifest) },
  ];
}

// [{ relativePath, content }] for a fresh WASM component folder (the
// "Create WASM Component" tile): logicKind:'wasm' manifest + embedded-WASM
// AND-gate logic with JS fallback.
export function buildWasmStarterFiles(folderType) {
  const manifest = wasmStarterManifest(folderType);
  return [
    { relativePath: 'manifest.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
    { relativePath: 'ui.tsx', content: wasmUiCode(folderType) },
    { relativePath: 'logic.ts', content: wasmLogicCode(folderType) },
    { relativePath: 'validation.ts', content: starterValidationCode() },
    { relativePath: 'index.ts', content: starterIndexCode(folderType) },
    { relativePath: 'schematic.ts', content: starterSchematicCode() },
    { relativePath: 'doc/index.html', content: starterDocCode(folderType, manifest) },
  ];
}

// [{ relativePath, content }] → projectFiles-shaped records for a folder
// (id === path, like board files). Used by both starters and by palette
// Edit→Duplicate (copied/generated file sets for the new folder).
export function filesToProjectFiles(folderType, files) {
  return (files || []).map(({ relativePath, content }) => {
    const path = `${COMPONENTS_ROOT}/${folderType}/${relativePath}`;
    return {
      id: path,
      path,
      name: relativePath.split('/').pop(),
      kind: 'code',
      componentFolder: folderType,
      content: String(content ?? ''),
      dirty: true,
    };
  });
}

export function buildStarterProjectFiles(folderType) {
  return filesToProjectFiles(folderType, buildStarterFiles(folderType));
}

export function buildWasmStarterProjectFiles(folderType) {
  return filesToProjectFiles(folderType, buildWasmStarterFiles(folderType));
}
